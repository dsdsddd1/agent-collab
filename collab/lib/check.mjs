// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { Board, automatic, consensus, messageName, noteName, reviewName, taskId, topicId } from './board.mjs';
import { alive, describe, entries, frontmatter, jsonText, location, read } from './files.mjs';
import { hostId, markerName } from './locks.mjs';
import { branch, dirty, invoke, outside, pathKey, published, verifyMain, worktrees } from './git.mjs';
import { issues } from './schema.mjs';

/** @typedef {{where:string,message:string}} Finding */
/** @param {string} root */
export function check(root) {
  /** @type {Finding[]} */ const errors = [];
  /** @type {Finding[]} */ const warnings = [];
  const error = (where,message) => errors.push({where,message});
  const warn = (where,message) => warnings.push({where,message});
  const file = rel => location(root,rel);
  const attempt = (where,fn) => { try { return fn(); } catch (e) { error(where,describe(e)); } };
  const list = rel => /** @type {fs.Dirent[]} */ (attempt(rel,() => entries(file(rel))) ?? []);
  /** @type {Map<string,any>} */ const records = new Map();
  function inspect(rel,kind,md = false) {
    attempt(rel,() => {
      const raw = read(file(rel));
      const doc = md ? frontmatter(raw) : JSON.parse(raw);
      const problems = issues(kind,md ? doc.header : doc);
      for (const msg of problems) error(rel,msg);
      if (!md && raw !== jsonText(doc)) warn(rel,'JSON 排版不标准（应为两格缩进、LF 换行、末尾换行），内容没问题；以后请用命令写');
      if (!problems.length) records.set(rel,doc);
    });
  }
  function directory(rel,dirs,files,extra = (_e) => false) {
    const rows = list(rel);
    for (const e of rows) {
      if ((e.isDirectory() && dirs.includes(e.name)) || (e.isFile() && files.includes(e.name)) || extra(e)) continue;
      error(path.posix.join(rel,e.name),e.name.endsWith('.tmp') ? '残留临时文件' : '多余条目或文件类型错误');
    }
    return rows;
  }
  const top = directory('.', ['board','work','main','collab'], ['AGENTS.md','CLAUDE.md','GEMINI.md','.DS_Store','Thumbs.db','desktop.ini'],e => e.isDirectory() && e.name.startsWith('.'));
  for (const name of ['board','work','main','collab','AGENTS.md','CLAUDE.md','GEMINI.md']) if (!top.some(e => e.name === name)) error(name,'缺少团队条目');
  directory('board',['tasks','topics','drafts','locks'],['team.json']);
  inspect('board/team.json','team');
  const team = records.get('board/team.json');
  const manager = team?.manager ?? null;
  const member = (who,human = true) => human && (who === 'human' || who === manager) || !!team?.members.includes(who);
  if (manager && team.members.includes(manager)) error('board/team.json','管理员不能同时是成员');
  if (team?.mode === 'lead' && (!member(team.lead,false) || team.peer_reviews !== 0)) error('board/team.json','主控须为成员，主控模式 peer_reviews 须为 0');
  directory('board/drafts',team ? [...team.members,'human',...(manager ? [manager] : [])] : [],[],e => !team && e.isDirectory());
  const locks = directory('board/locks',[],['merge.json'],e => e.isFile() && markerName.test(e.name));
  for (const e of locks) if (e.isFile() && (e.name === 'merge.json' || markerName.test(e.name))) inspect('board/locks/' + e.name,'lock');
  const lock = records.get('board/locks/merge.json');
  /** @type {[string,any][]} */
  const markers = locks.filter(e => e.isFile() && markerName.test(e.name)).map(e => ['board/locks/' + e.name,records.get('board/locks/' + e.name)]);
  const merging = lock && lock.action === 'merge' && alive(lock.pid) ? lock : null;
  const elsewhere = (/** @type {any} */ l) => typeof l?.host === 'string' && l.host !== hostId;
  const elsewhereText = (/** @type {any} */ l) => '是另一个环境（' + l.host + '）里的命令写的，这里（' + hostId + '）判断不了它还在不在。一个团队文件夹只能在一个环境里用，请到那个环境里运行 check 和 unlock';
  if (lock) {
    if (lock.action === 'recover') error('board/locks/merge.json','锁的用途不对：recover 只能出现在清理标记 recover-*.json 里');
    if (elsewhere(lock)) warn('board/locks/merge.json','锁' + elsewhereText(lock));
    else if (!alive(lock.pid)) warn('board/locks/merge.json','持锁进程已退出，下次有人拿锁时会自动清理');
    else if (Date.now() - Date.parse(lock.at) > 1800000) warn('board/locks/merge.json','锁已拿了超过 30 分钟。命令卡住了就先结束它，再由人或管理员运行 unlock；进程号 ' + lock.pid + ' 已经被别的程序占着（当初的命令早就退出了）时运行 unlock --pid ' + lock.pid);
  }
  for (const [rel,marker] of markers) {
    if (!marker) continue;
    if (marker.action !== 'recover') error(rel,'清理标记的用途必须是 recover');
    else if (elsewhere(marker)) warn(rel,'清理标记' + elsewhereText(marker));
    else if (!alive(marker.pid)) error(rel,'清理残留锁时被打断，确认没人在用后由人或管理员运行 unlock');
    else if (Date.now() - Date.parse(marker.at) > 600000) warn(rel,'清理标记立了超过 10 分钟，期间谁也拿不到锁。确认那个进程不是协作命令（进程号被别的程序重用了）后，由人或管理员运行 unlock --pid ' + marker.pid);
  }
  const taskDirs = directory('board/tasks',[],[],e => e.isDirectory() && taskId.test(e.name)).filter(e => e.isDirectory() && taskId.test(e.name));
  const topicDirs = directory('board/topics',[],[],e => e.isDirectory() && topicId.test(e.name)).filter(e => e.isDirectory() && topicId.test(e.name));
  /** @type {Map<string,any>} */ const cards = new Map();
  /** @type {Map<string,any>} */ const claims = new Map();
  /** @type {Map<string,any>} */ const topics = new Map();
  /** @type {Set<string>} */ const cancelledIds = new Set();
  for (const {name:id} of topicDirs) {
    const dir = 'board/topics/' + id, rel = dir + '/topic.json';
    const rows = directory(dir,[],['topic.json','decision.json'],e => e.isFile() && messageName.test(e.name));
    if (!rows.some(e => e.name === 'topic.json')) { error(rel,'议题目录里没有 topic.json（如果有人正在开议题，稍后再查）'); continue; }
    inspect(rel,'topic');
    const t = records.get(rel);
    if (t) {
      topics.set(id,t);
      if (t.id !== id) error(rel,'编号与目录不一致');
      if (team && (!member(t.opened_by) || !t.participants.every(p => member(p,false)) || (!automatic(t.decider) && !member(t.decider)))) error(rel,'发起人、参与者或拍板人不在团队内');
      if (manager && t.decider === manager) error(rel,'管理员不能当拍板人');
    }
    /** @type {import('./board.mjs').Message[]} */ const messages = [];
    for (const e of rows) {
      const m = messageName.exec(e.name), where = dir + '/' + e.name;
      if (!m) continue;
      inspect(where,'message',true);
      const doc = records.get(where);
      if (!doc) continue;
      const round = Number(m[1]), author = m[2];
      messages.push({...doc,round,author,id:e.name.slice(0,-3)});
      if (t && (!t.participants.includes(author) || round < 1 || round > t.rounds)) error(where,'发言者或轮次不合法');
      if (round === 1 && !['pass','propose'].includes(doc.header.stance)) error(where,'第一轮只能 propose 或 pass');
      if (['propose','object'].includes(doc.header.stance) && !doc.body.trim()) error(where,'发言必须有正文');
    }
    if (rows.some(e => e.name === 'decision.json')) inspect(dir + '/decision.json','decision');
    if (!t) continue;
    let completed = 0;
    while (completed < t.rounds && t.participants.every(p => messages.some(m => m.author === p && m.round === completed + 1))) completed++;
    for (const m of messages) {
      const where = dir + '/' + m.id + '.md';
      if (m.round > completed + 1) error(where,'上一轮尚未完成');
      if (m.header.on && !messages.some(p => p.id === m.header.on && p.header.stance === 'propose' && p.round < m.round)) error(where,'引用不是更早轮次的方案');
    }
    const where = dir + '/decision.json', d = records.get(where);
    let won = 0;
    for (let i = 1; i <= completed; i++) if (consensus(t,messages,i)) { won = i; break; }
    if (won && (!d || d.decided_by !== 'consensus' || d.round !== won)) error(where,'已有自动结论条件，结论记录不符或缺失');
    if (won && messages.some(m => m.round > won)) error(dir,'自动结论后还有后续轮次');
    if (d) {
      if (d.topic !== id || d.round !== completed) error(where,'议题编号或完成轮数不一致');
      if (d.proposal && !messages.some(m => m.id === d.proposal && m.header.stance === 'propose')) error(where,'采纳的方案不存在');
      if (d.decided_by === 'consensus') {
        if (!won || consensus(t,messages,d.round) !== d.proposal) error(where,'投票不满足自动结论');
      } else if (d.decided_by !== 'human' && !(d.decided_by === manager && (automatic(t.decider) ? d.round >= t.rounds : t.decider === 'human' && d.round >= 1)) &&
        (d.decided_by !== t.decider || !d.round)) error(where,'拍板身份或轮次不合法');
    }
  }
  for (const {name:id} of taskDirs) {
    const dir = 'board/tasks/' + id, rel = dir + '/task.json';
    const rows = directory(dir,['notes'],['task.json','claim.json','progress.json','merged.json','cancelled.json'],e => e.isFile() && reviewName.test(e.name));
    if (!rows.some(e => e.name === 'task.json')) { error(rel,'任务目录里没有 task.json（如果有人正在建任务，稍后再查）'); continue; }
    inspect(rel,'task');
    const task = records.get(rel);
    if (task) {
      cards.set(id,task);
      if (task.id !== id) error(rel,'编号与目录不一致');
      if (team && (!member(task.created_by) || task.created_by === manager || team.mode === 'lead' && ![team.lead,'human'].includes(task.created_by))) error(rel,'建任务的人没有权限');
      if (task.source && (!topics.has(task.source) || !records.has('board/topics/' + task.source + '/decision.json'))) error(rel,'来源议题缺失或尚无结论');
      if (!task.source && team?.mode === 'peer' && task.created_by !== 'human') error(rel,'成员建任务缺少来源');
    }
    for (const e of rows) {
      const m = reviewName.exec(e.name);
      if (m || ['claim.json','progress.json','merged.json','cancelled.json'].includes(e.name)) inspect(dir + '/' + e.name,m ? 'review' : e.name.slice(0,-5));
    }
    const claim = records.get(dir + '/claim.json'), merged = records.get(dir + '/merged.json'), cancelled = records.get(dir + '/cancelled.json');
    if (cancelled) cancelledIds.add(id);
    if (cancelled && team && task && ![task.created_by,team.lead,'human'].includes(cancelled.by)) error(dir + '/cancelled.json','取消人没有权限：只有建任务的人、主控或人能取消');
    if (claim) {
      claims.set(id,claim);
      if (claim.branch !== 'collab/' + id || team && (!member(claim.member,false) || !member(claim.by) ||
          claim.by !== 'human' && claim.by !== (team.mode === 'lead' ? team.lead : claim.member))) error(dir + '/claim.json','领取人、指派人或任务分支不合法');
    }
    if (merged && team && merged.merged_by !== 'human' && merged.merged_by !== (team.mode === 'lead' ? team.lead : claim?.member)) error(dir + '/merged.json','合并人与权限不符');
    if (merged && cancelled) warn(dir,'任务标了取消，但其实已经合进了主分支，按已合并算');
    for (const e of rows) {
      const where = dir + '/' + e.name, doc = records.get(where);
      if (!doc || e.name === 'task.json') continue;
      if (doc.task !== id) error(where,'内容任务号与目录不一致');
      if (!claim && e.name !== 'claim.json' && e.name !== 'cancelled.json') error(where,'缺少领取记录');
      if (e.name === 'progress.json' && doc.member !== claim?.member) error(where,'进度作者不是领取人');
      const m = reviewName.exec(e.name);
      if (m && (m[1] !== doc.reviewer || team && (!member(doc.reviewer) || doc.reviewer === manager || doc.reviewer !== 'human' &&
          (team.mode === 'lead' ? doc.reviewer !== team.lead : doc.reviewer === claim?.member)))) error(where,'审查人和文件名或权限不符');
    }
    if (rows.some(e => e.name === 'notes')) {
      const notes = directory(dir + '/notes',[],[],e => e.isFile() && noteName.test(e.name));
      for (const e of notes) {
        const m = noteName.exec(e.name);
        if (!m) continue;
        const where = dir + '/notes/' + e.name;
        inspect(where,'note',true);
        const note = records.get(where);
        if (team && (!member(m[2]) || note?.header.to && !member(note.header.to))) error(where,'留言人或收件人不是成员');
      }
      for (const e of notes) {
        const where = dir + '/notes/' + e.name, re = records.get(where)?.header.re;
        if (re && !(re < e.name && records.get(dir + '/notes/' + re)?.header.kind === 'question')) error(where,'re 指向的不是本任务里更早的一条提问');
      }
    }
  }
  const done = id => records.has('board/tasks/' + id + '/merged.json');
  for (const [id,t] of cards) {
    const where = 'board/tasks/' + id + '/task.json';
    for (const dep of t.after) {
      if (!cards.has(dep)) error(where,'前置任务不存在 ' + dep);
    }
    const todo = [...t.after], seen = new Set();
    while (todo.length) {
      const d = todo.pop();
      if (d === id) { error(where,'任务依赖成环'); break; }
      if (!seen.has(d)) todo.push(...(cards.get(d)?.after ?? []));
      seen.add(d);
    }
  }
  for (const [rel,l] of [['board/locks/merge.json',lock],...markers]) {
    // 管理员只会为重跑取消清理、或顺手清理残留锁拿锁，不合并、不审查、不改任务卡。
    const known = l && (l.task === null ? l.action === 'recover' : cards.has(l.task));
    if (l && (!known || team && (!member(l.member) || l.member === manager && !['cancel','recover'].includes(l.action)))) error(rel,'锁引用未知任务或成员，或者是管理员拿锁去做它不该做的事');
  }
  // 继续执行独立 Git 检查，即使协作板上另一个文件损坏。
  const main = path.resolve(root,'main');
  const trees = /** @type {Map<string,string>|undefined} */ (attempt('main',() => {
    verifyMain(file('main'));
    return worktrees(main);
  }));
  if (team && trees) attempt('main',() => {
    if (branch(main) !== team.main_branch) error('main','未在主分支 ' + team.main_branch);
    if (!merging && dirty(main).length) error('main','有未提交或未跟踪的改动');
    if (invoke(main,['rev-parse','--verify','--quiet','MERGE_HEAD']).status === 0) error('main','有没完成的 git 合并（协作工具不会留下这种状态），请人检查 git -C main status');
  });
  const claiming = lock && lock.action === 'claim' && alive(lock.pid) ? lock : null;
  // 开头读锁和这里看工作树之间，可能刚好有人开始领取：报「领取被打断」之前再读一次锁和领取记录。
  const claimStarted = (/** @type {string} */ id) => {
    if (fs.existsSync(path.resolve(root,'board/tasks',id,'claim.json'))) return true;
    try {
      const l = JSON.parse(read(path.resolve(root,'board/locks/merge.json')));
      return l.action === 'claim' && l.task === id && alive(l.pid);
    } catch { return false; }
  };
  const work = list('work');
  const known = new Set([pathKey(main)]);
  for (const [id,card] of cards) {
    const claim = claims.get(id), ended = done(id) || cancelledIds.has(id);
    const rel = 'work/' + id, cwd = path.resolve(root,rel), key = pathKey(cwd), ref = 'refs/heads/collab/' + id;
    known.add(key);
    const exists = work.some(e => e.isDirectory() && e.name === id);
    const registered = trees?.has(key);
    // 上次合并快进了主分支、没来得及写记录：主分支上的事实和协作板对不上，要补记录。正在合并这个任务时不算。
    if (team && claim && !done(id) && trees && !(merging && merging.task === id)) attempt(rel,() => {
      const found = published(main,team.main_branch,id,claim.base);
      if (found) error('board/tasks/' + id,'主分支上已经有这个任务的合并提交 ' + found.commit + '，但没有合并记录（上次合并在最后一步被打断）。请能合并这个任务的人运行 merge ' + id + ' 补上记录');
    });
    if (ended) {
      // 取消的任务按规定保留分支，只有工作树残留才提醒。
      const branchLeft = done(id) && trees && invoke(main,['show-ref','--verify','--quiet',ref]).status === 0;
      if (exists || registered || branchLeft) warn(rel,(done(id) ? '任务已合并，工作树或分支没删掉' : '任务已取消，工作树没删掉') + '。处理掉占用后重新运行 ' + (done(id) ? 'merge ' : 'task cancel ') + id + ' 再清理');
    } else if (claim) {
      if (!exists || !registered || trees?.get(key) !== ref) error(rel,'任务工作树与 Git 登记或分支不符');
      if (exists && team && registered) attempt(rel,() => {
        if (branch(cwd) !== claim.branch) error(rel,'工作树当前分支不符');
        for (const name of outside(cwd,team.main_branch,card.paths)) error(rel,'改动越界：' + name);
      });
    } else if ((exists || registered) && claiming?.task !== id && !claimStarted(id)) error(rel,'未领取任务有工作树（可能是上次领取被打断留下的）：重新运行 claim ' + id + ' 会接着用；不想要就请人删掉 work/' + id + ' 和分支 collab/' + id);
  }
  // 合并时跑检查用的临时工作树：只有持锁进程还在、而且就是锁里记的那一个时才算正常。
  const temp = merging?.worktree ?? null;
  if (temp) known.add(pathKey(path.resolve(root,temp)));
  for (const e of work) {
    if (temp && 'work/' + e.name === temp) continue;
    if (/^\.merge-/.test(e.name)) error('work/' + e.name,'残留的合并临时目录（上次合并被打断），确认没人在合并后用 unlock 清理');
    else if (!e.isDirectory() || !cards.has(e.name)) error('work/' + e.name,'多余工作树条目');
  }
  if (trees) for (const key of trees.keys()) if (!known.has(key)) error(key,/\/\.merge-T-/.test(key) ? '残留的合并临时工作树，确认没人在合并后用 unlock 清理' : 'Git 登记了多余工作树');
  // 共同的状态推导也必须能从磁盘记录完成。
  if (team && !errors.length) attempt('board',() => {
    const b = new Board(root);
    for (const id of cards.keys()) b.task(id);
    for (const id of topics.keys()) b.topic(id);
  });
  return {errors,warnings};
}
