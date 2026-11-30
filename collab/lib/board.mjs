// @ts-check
import fs from 'node:fs';
import { entries, frontmatter, location, optional, read, record, refuse } from './files.mjs';
import { head } from './git.mjs';

export const taskId = /^T-[0-9]{3,}$/;
export const topicId = /^D-[0-9]{3,}$/;
export const actorName = '(?:[a-z][a-z0-9-]{1,31})';
export const reviewName = new RegExp('^review-(' + actorName + ')\\.json$');
export const noteName = new RegExp('^(\\d{8}T\\d{9}Z)-(' + actorName + ')\\.md$');
export const messageName = new RegExp('^r(\\d{2})-(' + actorName + ')\\.md$');
/** @param {string} state */
export const closed = state => ['cancelled', 'merged'].includes(state);
/** 手上正在干的状态：讨论模式下有这样的任务就不能再领新的。 @param {string} state */
export const busy = state => ['working', 'blocked', 'changes'].includes(state);
export const compactTime = iso => iso.replace(/[-:.]/g, '');
export const automatic = decider => ['all', 'majority'].includes(decider);

/** @typedef {{header:Record<string,string>,body:string,author:string,id:string,round:number}} Message */
/** @param {any} topic @param {Message[]} messages @param {number} round */
export function consensus(topic, messages, round) {
  if (!automatic(topic.decider)) return null;
  const votes = messages.filter(m => m.round === round);
  if (!topic.participants.every(p => votes.some(m => m.author === p))) return null;
  const threshold = topic.decider === 'all' ? topic.participants.length : Math.floor(topic.participants.length / 2) + 1;
  for (const {header} of votes) {
    if (header.stance !== 'support') continue;
    if (votes.filter(m => m.header.stance === 'support' && m.header.on === header.on).length >= threshold &&
        !votes.some(m => m.header.stance === 'object' && m.header.on === header.on)) return header.on;
  }
  return null;
}

export class Board {
  /** @param {string} root */
  constructor(root) {
    this.root = fs.realpathSync(root);
    this.main = this.path('main');
    this.team = record(this.path('board/team.json'), 'team');
  }
  /** @param {...string} parts */
  path(...parts) { return location(this.root, ...parts); }
  /** 管理员编号，没有就是 null。 */
  get manager() { return this.team.manager ?? null; }
  /** human 为 true 时，人和管理员也算有效身份。
   * @param {string} who @param {boolean} [human] */
  member(who, human = true) {
    if (!(human && (who === 'human' || who === this.manager)) && !this.team.members.includes(who)) refuse('身份或成员编号无效，请运行 node collab/cli.mjs prompt 查看成员，并指定正确编号');
    return who;
  }
  /** @param {'tasks'|'topics'} group @param {string} id @param {string} [file] */
  file(group, id, file = '') {
    if (!(group === 'tasks' ? taskId : topicId).test(id)) refuse('编号无效，请运行 node collab/cli.mjs status 查看编号');
    return this.path('board', group, id, file);
  }
  /** 编号目录，含刚占住编号、卡片还没写好的。 @param {'tasks'|'topics'} group */
  dirs(group) {
    return entries(this.path('board', group)).filter(e => e.isDirectory() && (group === 'tasks' ? taskId : topicId).test(e.name)).map(e => e.name)
      .sort((a,b) => Number(a.slice(2)) - Number(b.slice(2)));
  }
  /** 已建好的任务或议题。 @param {'tasks'|'topics'} group */
  ids(group) {
    const card = group === 'tasks' ? 'task.json' : 'topic.json';
    return this.dirs(group).filter(id => fs.existsSync(this.path('board', group, id, card)));
  }
  /** @param {'tasks'|'topics'} group */
  nextId(group) {
    const last = this.dirs(group).at(-1);
    return (group === 'tasks' ? 'T-' : 'D-') + String(BigInt(last?.slice(2) ?? '0') + 1n).padStart(3, '0');
  }
  canReview(who, owner) {
    return who === 'human' || (this.team.members.includes(who) && (this.team.mode === 'lead' ? who === this.team.lead : who !== owner));
  }
  canMerge(who, owner) { return who === 'human' || (this.team.mode === 'lead' ? who === this.team.lead : who === owner); }
  /** @param {string} id */
  task(id) {
    const file = (name) => this.file('tasks', id, name);
    if (!fs.existsSync(file('task.json'))) refuse('找不到任务 ' + id + '，请运行 node collab/cli.mjs status');
    const card = record(file('task.json'), 'task');
    const claim = optional(file('claim.json'), 'claim'), progress = optional(file('progress.json'), 'progress');
    const merged = optional(file('merged.json'), 'merged');
    const cancelled = optional(file('cancelled.json'), 'cancelled');
    const reviews = entries(file('')).filter(e => reviewName.test(e.name)).map(e => {
      const r = record(file(e.name), 'review');
      if (e.name !== 'review-' + r.reviewer + '.json' || r.task !== id) refuse('审查文件编号不一致，请运行 node collab/cli.mjs check');
      return r;
    });
    if (card.id !== id || [claim, progress, merged, cancelled].some(r => r && r.task !== id) ||
       (claim && (claim.branch !== 'collab/' + id || !this.team.members.includes(claim.member)))) refuse('任务记录不一致，请运行 node collab/cli.mjs check');
    const notes = fs.existsSync(file('notes')) ? entries(file('notes')).flatMap(e => {
      const m = noteName.exec(e.name);
      return m ? [{...frontmatter(read(file('notes/' + e.name))), time: m[1], author: m[2], name: e.name}] : [];
    }) : [];
    const owner = claim?.member ?? null;
    let state = 'open';
    /** @type {string|null} */
    let current = null;
    // 主分支上的事实为准：合并记录只在主分支真有这个任务的提交时才写，所以有它就算已合并。
    if (merged) state = 'merged';
    else if (cancelled) state = 'cancelled';
    else if (claim) {
      state = progress?.state === 'blocked' ? 'blocked' : 'working';
      if (progress?.state === 'ready') {
        current = head(this.main, 'refs/heads/collab/' + id);
        if (progress.head === current) {
          const valid = reviews.filter(r => r.head === current && this.canReview(r.reviewer, owner));
          if (valid.some(r => r.verdict === 'changes')) state = 'changes';
          else if (valid.some(r => r.reviewer === 'human') || valid.length >= (this.team.mode === 'lead' ? 1 : this.team.peer_reviews)) state = 'approved';
          else state = 'ready';
        }
      }
    }
    return {id, file, card, claim, progress, reviews, merged, cancelled, notes, state, owner, current, work: this.path('work', id)};
  }
  /** @param {string} id */
  topic(id) {
    const file = name => this.file('topics', id, name);
    if (!fs.existsSync(file('topic.json'))) refuse('找不到议题 ' + id + '，请运行 node collab/cli.mjs status');
    const card = record(file('topic.json'), 'topic');
    if (card.id !== id) refuse('议题编号不一致，请运行 node collab/cli.mjs check');
    const decision = optional(file('decision.json'), 'decision');
    const messages = entries(file('')).flatMap(e => {
      const m = messageName.exec(e.name);
      return m ? [{...frontmatter(read(file(e.name))), round: Number(m[1]), author: m[2], id: e.name.slice(0,-3)}] : [];
    });
    let completed = 0;
    while (completed < card.rounds && card.participants.every(p => messages.some(m => m.author === p && m.round === completed + 1))) completed++;
    const round = Math.min(card.rounds, completed + 1);
    const spoken = messages.filter(m => m.round === round).map(m => m.author);
    const missing = card.participants.filter(p => !spoken.includes(p));
    return {id, file, card, messages, decision, completed, round, spoken, missing};
  }
}
