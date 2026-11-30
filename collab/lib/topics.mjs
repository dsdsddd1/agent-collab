// @ts-check
import fs from 'node:fs';
import { automatic, consensus } from './board.mjs';
import { claimDir, command, input, markdown, now, refuse, save, Taken } from './files.mjs';
import { csv } from './options.mjs';
/** @typedef {import('./board.mjs').Board} Board */
/** @typedef {import('./options.mjs').Options} Options */
/** @typedef {ReturnType<Board['topic']>} Topic */

/** @param {Board} b @param {Options} o @param {string} who */
export function openTopic(b,o,who) {
  let id = b.nextId('topics');
  const participants = o.has('participants') ? csv(o.need('participants')) : b.team.members;
  const decider = o.get('decider',b.team.lead ?? 'all');
  for (const p of participants) b.member(p,false);
  if (!automatic(decider)) b.member(decider);
  if (decider === b.manager) refuse('管理员不能当拍板人；要人拍板就用 --decider human，管理员会转告');
  const card = {id,title:o.need('title'),question:o.need('question'),participants,rounds:o.integer('rounds',3),decider,
    context:o.all('context'),opened_by:who,at:now()};
  input('topic',card);
  while (!claimDir(b.file('topics',id))) {
    id = b.nextId('topics');
    card.id = id;
  }
  try { save(b.file('topics',id,'topic.json'),'topic',card,true); }
  catch (error) {
    fs.rmSync(b.file('topics',id),{recursive:true,force:true});
    throw error;
  }
  console.log('已开议题 ' + id);
}
/** @param {Topic} t @param {string} by @param {string|null} proposal @param {string} summary @param {number} round */
function conclude(t,by,proposal,summary,round) {
  const data = {topic:t.id,decided_by:by,proposal,round,summary,at:now()};
  input('decision',data);
  save(t.file('decision.json'),'decision',data,true);
}
/** 自动结论可能被同时发完言的另一位参与者先写了，内容相同，不算错。
 * @param {Topic} t */
function settleQuietly(t) {
  try { return settle(t); }
  catch (error) { if (error instanceof Taken) return true; throw error; }
}
/** @param {Topic} t */
function settle(t) {
  for (let r = 1; r <= t.completed; r++) {
    const choice = consensus(t.card,t.messages,r);
    if (choice) {
      conclude(t,'consensus',choice,'第 ' + r + ' 轮' + (t.card.decider === 'all' ? '全员支持' : '过半数支持且无人反对') + '，采纳方案 ' + choice,r);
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
  if (t.decision || settleQuietly(t)) refuse('议题已有结论，请查看 board/topics/' + t.id + '/decision.json');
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
  body.done();
  console.log('已记录 ' + t.id + ' 第 ' + t.round + ' 轮发言 ' + id + (stance === 'propose' ? '，这是一个新方案，方案号 ' + id : ''));
  const after = b.topic(t.id);
  if (settleQuietly(after)) {
    console.log('本轮结束，达成结论：采纳方案 ' + b.topic(t.id).decision?.proposal + '，见 board/topics/' + t.id + '/decision.json');
  } else if (after.completed >= t.round) {
    const decider = automatic(after.card.decider) ? '人' : ' ' + after.card.decider + ' ';
    console.log(after.completed >= after.card.rounds ? '最后一轮结束，没有达成结论，等' + decider + '拍板' : '第 ' + t.round + ' 轮结束，没有达成结论，第 ' + (t.round + 1) + ' 轮开始');
  }
}
/** @param {Board} b @param {Options} o @param {string} who */
export function decide(b,o,who) {
  const t = b.topic(o.id());
  // 管理员只替人记决定：轮数用完仍没结论的自动议题，或指定由人拍板、已完成至少一轮的议题。
  const forHuman = automatic(t.card.decider) ? t.completed >= t.card.rounds : t.card.decider === 'human' && t.completed > 0;
  const allowed = who === 'human' || (who === t.card.decider && t.completed > 0) || (who === b.manager && forHuman);
  if (!allowed) refuse(who === b.manager ? '管理员只能给交给人拍板的讨论（轮数用完仍没结论，或指定由人拍板且已完成一轮）记下人的决定，请运行 ' + command + 'status' : '只有人或已完成至少一轮的指定拍板人能拍板，请运行 ' + command + 'status');
  if (t.decision || settleQuietly(t)) refuse('已有结论，请查看 board/topics/' + t.id + '/decision.json');
  const choice = o.get('proposal'), summary = o.get('summary');
  if (!choice && !summary.trim()) refuse('请指定 --proposal <方案号> 或 --summary <结论>');
  if (choice) proposal(t,choice);
  conclude(t,who,choice || null,summary,t.completed);
  console.log('已为 ' + t.id + ' 写入结论');
}
