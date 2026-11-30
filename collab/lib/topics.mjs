// @ts-check
import path from 'node:path';
import { automatic, consensus } from './board.mjs';
import { command, input, markdown, now, publish, refuse, save } from './files.mjs';
import { csv } from './options.mjs';
/** @typedef {import('./board.mjs').Board} Board */
/** @typedef {import('./options.mjs').Options} Options */
/** @typedef {ReturnType<Board['topic']>} Topic */

/** @param {Board} b @param {Options} o @param {string} who */
export function openTopic(b,o,who) {
  const id = b.nextId('topics');
  const participants = o.has('participants') ? csv(o.need('participants')) : b.team.members;
  const decider = o.get('decider',b.team.lead ?? 'all');
  for (const p of participants) b.member(p,false);
  if (!automatic(decider)) b.member(decider);
  const card = {id,title:o.need('title'),question:o.need('question'),participants,rounds:o.integer('rounds',3),decider,
    context:o.all('context'),opened_by:who,at:now()};
  input('topic',card);
  publish(b.root,b.file('topics',id),dir => save(path.join(dir,'topic.json'),'topic',card,true));
  console.log('已开议题 ' + id);
}
/** @param {Topic} t @param {string} by @param {string|null} proposal @param {string} summary @param {number} round */
function conclude(t,by,proposal,summary,round) {
  const data = {topic:t.id,decided_by:by,proposal,round,summary,at:now()};
  input('decision',data);
  save(t.file('decision.json'),'decision',data,true);
}
/** @param {Topic} t */
function settle(t) {
  for (let r = 1; r <= t.completed; r++) {
    const choice = consensus(t.card,t.messages,r);
    if (choice) {
      conclude(t,'consensus',choice,'本轮按讨论规则采纳方案 ' + choice,r);
      return true;
    }
  }
  return false;
}
/** @param {Topic} t @param {string} ref @param {number} [before] */
function proposal(t,ref,before = Infinity) {
  if (!t.messages.some(m => m.id === ref && m.round < before && m.header.stance === 'propose')) refuse('引用必须指向已提出的方案，发言只能引用更早轮次，请查看 board/topics/' + t.id);
}
/** @param {Board} b @param {Options} o @param {string} who */
export function say(b,o,who) {
  const t = b.topic(o.id());
  if (!t.card.participants.includes(who)) refuse('只有议题参与者能发言，请运行 ' + command + 'status');
  if (t.decision || settle(t)) refuse('议题已有结论，请查看 board/topics/' + t.id + '/decision.json');
  if (t.completed >= t.card.rounds) refuse('轮次已用完，请运行 ' + command + 'next --me human');
  if (t.spoken.includes(who)) refuse('你已发言，请等本轮其他人，运行 ' + command + 'wait --me ' + who);
  const stance = o.need('stance'), on = o.get('on');
  const header = {stance,...(o.has('on') ? {on} : {})};
  input('message',header);
  if (t.round === 1 && !['propose','pass'].includes(stance)) refuse('第一轮只能提出方案或弃权，请用 --stance propose 或 pass');
  if (on) proposal(t,on,t.round);
  const body = o.body(b,who);
  if (['propose','object'].includes(stance) && !body.text.trim()) refuse('方案和反对意见须有正文，请给文字或 --file <草稿>');
  const id = 'r' + String(t.round).padStart(2,'0') + '-' + who;
  markdown(t.file(id + '.md'),'message',header,body.text);
  settle(b.topic(t.id));
  body.done();
  console.log('已记录 ' + t.id + ' 的发言 ' + id);
}
/** @param {Board} b @param {Options} o @param {string} who */
export function decide(b,o,who) {
  const t = b.topic(o.id());
  if (who !== 'human' && (t.card.decider !== who || !t.completed)) refuse('只有人或已完成至少一轮的指定拍板人能拍板，请运行 ' + command + 'status');
  if (t.decision || settle(t)) refuse('已有结论，请查看 board/topics/' + t.id + '/decision.json');
  const choice = o.get('proposal'), summary = o.get('summary');
  if (!choice && !summary.trim()) refuse('请指定 --proposal <方案号> 或 --summary <结论>');
  if (choice) proposal(t,choice);
  conclude(t,who,choice || null,summary,t.completed);
  console.log('已为 ' + t.id + ' 写入结论');
}
