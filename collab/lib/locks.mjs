// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { alive, command, entries, now, read, refuse, save, Taken } from './files.mjs';
import { invoke, pathKey, worktrees } from './git.mjs';
import { issues } from './schema.mjs';
/** @typedef {import('./board.mjs').Board} Board */
/** @typedef {'merge'|'review'|'edit'|'cancel'} Action */

/*
 * 全队只有一把锁 board/locks/merge.json，拿到的人才能做：
 * - merge 从头拿到尾（要跑检查命令，可能好几分钟）；
 * - review、task edit、task cancel 只在读状态、写记录的那一下拿（一眨眼）。
 * 这样合并的最后核对和快进之间，不会有人插进来写审查意见、改任务卡或取消任务。
 * 锁被这些短操作拿着时等一会儿再试（最多 10 秒）；被合并拿着就直接拒绝，等合并完再来。
 * 持锁进程已经不在了，由下一个拿锁的人清理；清理前先排他新建 recover.json，同一时间只有一个人在清理。
 */
export const actionName = {merge:'合并', review:'审查', edit:'改任务卡', cancel:'取消', recover:'清理残留锁'};
/** @param {Board} b */
const lockFile = b => b.path('board/locks/merge.json');
/** @param {Board} b */
const recoverFile = b => b.path('board/locks/recover.json');
export const tempName = /^\.merge-T-[0-9]{3,}-[0-9]+$/;
const shortWait = 10000;

/** 同步等一会儿（命令是同步写的，这里不值得改成异步）。 @param {number} ms */
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);

/** 读锁。内容坏了（手改坏了）也返回，方便人或管理员清理。
 * @param {string} file @returns {any} */
function readLock(file) {
  if (!fs.existsSync(file)) return null;
  try {
    const data = JSON.parse(read(file));
    return issues('lock',data).length ? {broken:true} : data;
  } catch { return {broken:true}; }
}
/** @param {Board} b */
export const currentLock = b => readLock(lockFile(b));

/** 删掉合并用的临时工作树。它只装着检查命令跑出来的东西，可以强删。
 * @param {Board} b @param {string|null|undefined} rel */
export function removeTemp(b,rel) {
  if (!rel) return;
  const name = path.basename(rel);
  if (!tempName.test(name) || path.dirname(rel) !== 'work') return;
  const dir = b.path('work',name);
  if (worktrees(b.main).has(pathKey(dir))) invoke(b.main,['worktree','remove','--force','--',dir]);
  if (fs.existsSync(dir)) fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  invoke(b.main,['worktree','prune']);
}
/** 持锁进程已经不在了：删掉它留下的临时工作树和锁。返回 false 表示别人正在清理，稍后再看。
 * @param {Board} b @param {string} who @param {any} lock */
function recover(b,who,lock) {
  const marker = {member:who,task:lock.task,action:'recover',pid:process.pid,worktree:null,at:now()};
  try { save(recoverFile(b),'lock',marker,true); }
  catch (error) {
    if (!(error instanceof Taken)) throw error;
    const other = readLock(recoverFile(b));
    if (other && !other.broken && alive(other.pid)) return false;
    refuse('上次清理残留锁时被打断，留下了 board/locks/recover.json；请人或管理员运行 ' + command + 'unlock');
  }
  try {
    // 读锁和动手之间锁可能被别人换掉了（那个人已经清理过，又拿了新锁），换了就不动。
    const again = readLock(lockFile(b));
    if (again && !again.broken && again.pid === lock.pid && again.at === lock.at) {
      console.error('提醒：上次 ' + lock.member + ' ' + actionName[lock.action] + ' ' + lock.task + ' 时被中途打断，现在清掉它留下的锁' + (lock.worktree ? '和临时目录' : '') + '。');
      removeTemp(b,again.worktree);
      fs.rmSync(lockFile(b),{force:true});
    }
  } finally {
    if (readLock(recoverFile(b))?.pid === process.pid) fs.rmSync(recoverFile(b),{force:true});
  }
  return true;
}
/** 拿锁。被短操作拿着就等一会儿再试；被合并拿着就拒绝；持锁进程已经不在就先清理再拿。
 * @param {Board} b @param {string} who @param {string} id @param {Action} action */
export function acquire(b,who,id,action) {
  const data = {member:who,task:id,action,pid:process.pid,worktree:action === 'merge' && b.team.check_command ? 'work/.merge-' + id + '-' + process.pid : null,at:now()};
  const deadline = Date.now() + shortWait;
  while (true) {
    try { save(lockFile(b),'lock',data,true); return data; }
    catch (error) { if (!(error instanceof Taken)) throw error; }
    const lock = readLock(lockFile(b));
    if (!lock) continue;
    if (lock.broken) refuse('锁 board/locks/merge.json 内容损坏。确认没人在合并后，请人或管理员运行 ' + command + 'unlock');
    if (!alive(lock.pid)) {
      if (recover(b,who,lock)) continue;
    } else if (lock.action === 'merge') {
      refuse(lock.member + ' 正在合并 ' + lock.task + '，合并期间别人不能' + actionName[action] + '。请等合并结束（可以先运行 ' + command + 'wait --me ' + who + '）再重新运行刚才的命令');
    }
    if (Date.now() > deadline) refuse(lock.member + ' 正在' + actionName[lock.action] + ' ' + lock.task + '，锁一直没放开。请稍后重新运行刚才的命令；一直这样就运行 ' + command + 'check 并告诉人');
    pause(100);
  }
}
/** 只删自己的锁：人中途解锁后，别人可能已经拿了新锁。 @param {Board} b @param {{pid:number,at:string}} data */
export function release(b,data) {
  const lock = readLock(lockFile(b));
  if (lock && lock.pid === data.pid && lock.at === data.at) fs.rmSync(lockFile(b),{force:true});
}
/** 拿着锁做一件短事。 @template T @param {Board} b @param {string} who @param {string} id @param {Action} action @param {() => T} fn @returns {T} */
export function hold(b,who,id,action,fn) {
  const lock = acquire(b,who,id,action);
  try { return fn(); }
  finally { release(b,lock); }
}
/** 人或管理员强制解锁：删锁（内容损坏的也删）、清理中断留下的 recover.json 和所有合并临时工作树。
 * @param {Board} b @param {string} who */
export function unlock(b,who) {
  if (who !== 'human' && who !== b.manager) refuse('只有人或管理员能解锁，请告诉人');
  const lock = readLock(lockFile(b)), marker = readLock(recoverFile(b));
  const temps = fs.existsSync(b.path('work')) ? entries(b.path('work')).filter(e => tempName.test(e.name)).map(e => 'work/' + e.name) : [];
  if (!lock && !marker && !temps.length) { console.log('没有锁，也没有残留的合并临时目录，不用解'); return; }
  for (const rel of temps) removeTemp(b,rel);
  fs.rmSync(lockFile(b),{force:true});
  fs.rmSync(recoverFile(b),{force:true});
  const parts = [];
  if (lock?.broken) parts.push('删除了内容损坏的锁');
  else if (lock) parts.push('解除了 ' + lock.member + ' ' + actionName[lock.action] + ' ' + lock.task + ' 时拿的锁' + (alive(lock.pid) ? '（持锁进程 ' + lock.pid + ' 还在运行，请确认它不是真的在做）' : ''));
  if (marker) parts.push('删除了清理中断留下的 recover.json');
  if (temps.length) parts.push('删掉了合并临时目录');
  console.log('已' + parts.join('，'));
}
