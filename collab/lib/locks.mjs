// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { alive, command, entries, hasCode, now, read, refuse, save, Taken } from './files.mjs';
import { invoke, pathKey, worktrees } from './git.mjs';
import { issues } from './schema.mjs';
/** @typedef {import('./board.mjs').Board} Board */
/** @typedef {'merge'|'claim'|'progress'|'review'|'edit'|'cancel'} Action */

/*
 * 全队只有一把锁 board/locks/merge.json，拿到的人才能做：
 * - merge 从头拿到尾（要跑检查命令，可能好几分钟）；
 * - claim、progress、review、task edit、task cancel 只在读状态、写记录的那一下拿。
 * 这样合并的最后核对和快进之间，不会有人插进来领取、改进度、写审查意见、改任务卡或取消任务。
 * 锁被这些短操作拿着时等一会儿再试（最多 10 秒）；被合并拿着就直接拒绝，等合并完再来。
 *
 * 清理残留锁（自动清理和人工 unlock 都一样）先排他新建 board/locks/recover.json，清理完再删掉它。
 * recover.json 在的时候谁也不拿锁：拿锁的人先看它在不在，建好锁之后再看一次，在就把刚建的锁删掉退回去。
 * 清理的人建好 recover.json 之后才读锁，所以两边至少有一方能看见对方，清理不会删掉别人刚拿到的新锁。
 * 清理的人只删它读到的那一份锁（进程号和时间都对得上才删）。
 * recover.json 的进程已经不在了，说明清理本身被打断：命令一律拒绝，等人或管理员 unlock。
 */
export const actionName = {merge:'合并', claim:'领取', progress:'报进度', review:'审查', edit:'改任务卡', cancel:'取消', recover:'清理残留锁'};
/** @param {Board} b */
const lockFile = b => b.path('board/locks/merge.json');
/** @param {Board} b */
const recoverFile = b => b.path('board/locks/recover.json');
export const tempName = /^\.merge-T-[0-9]{3,}-[0-9]+$/;
const shortWait = 10000;

/** 同步等一会儿（命令是同步写的，这里不值得改成异步）。 @param {number} ms */
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);

/** 读锁文件原文。不存在或正被删除时返回 null。 @param {string} file */
function raw(file) {
  try { return read(file); }
  catch (error) {
    if (['ENOENT','EPERM','EBUSY'].some(code => hasCode(error,code))) return null;
    throw error;
  }
}
/** 解析锁。内容坏了（手改坏了）也返回，方便人或管理员清理。 @param {string|null} text @returns {any} */
function parse(text) {
  if (text === null) return null;
  try {
    const data = JSON.parse(text);
    return issues('lock',data).length ? {broken:true} : data;
  } catch { return {broken:true}; }
}
/** @param {string} file */
const readLock = file => parse(raw(file));
/** @param {any} a @param {any} b */
const same = (a,b) => !!a && !!b && !a.broken && !b.broken && a.pid === b.pid && a.at === b.at;
/** @param {Board} b */
export const currentLock = b => readLock(lockFile(b));
/** @param {Board} b */
export const currentMarker = b => readLock(recoverFile(b));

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
/** 排他新建清理标记 recover.json。别人已经建了就返回 null。
 * @param {Board} b @param {string} who @param {string|null} task */
function mark(b,who,task) {
  const marker = {member:who,task,action:'recover',pid:process.pid,worktree:null,at:now()};
  try { save(recoverFile(b),'lock',marker,true); return marker; }
  catch (error) { if (error instanceof Taken) return null; throw error; }
}
/** 删掉自己的清理标记。 @param {Board} b @param {any} marker */
function unmark(b,marker) {
  if (same(readLock(recoverFile(b)),marker)) fs.rmSync(recoverFile(b),{force:true});
}
/** 清理标记在不在、要不要等。坏了或进程不在就拒绝。 @param {Board} b */
function frozen(b) {
  const marker = readLock(recoverFile(b));
  if (!marker) return false;
  if (marker.broken || !alive(marker.pid)) refuse('上次清理残留锁时被打断，留下了 board/locks/recover.json。确认没人在用后，请人或管理员运行 ' + command + 'unlock');
  return true;
}
/** 持锁进程已经不在了：删掉它留下的临时工作树和锁。返回 false 表示别人正在清理。
 * @param {Board} b @param {string} who @param {any} lock */
function recover(b,who,lock) {
  const marker = mark(b,who,lock.task);
  if (!marker) return false;
  try {
    // 建好标记以后再核对一次：只删上面看到的那一份锁。
    if (same(readLock(lockFile(b)),lock)) {
      console.error('提醒：上次 ' + lock.member + ' ' + actionName[lock.action] + ' ' + lock.task + ' 时被中途打断，现在清掉它留下的锁' + (lock.worktree ? '和临时目录' : '') + '。');
      removeTemp(b,lock.worktree);
      fs.rmSync(lockFile(b),{force:true});
    }
  } finally { unmark(b,marker); }
  return true;
}
/** 拿锁。被短操作拿着、或有人正在清理时等一会儿再试；被合并拿着就拒绝；持锁进程已经不在就先清理再拿。
 * @param {Board} b @param {string} who @param {string} id @param {Action} action */
export function acquire(b,who,id,action) {
  const data = {member:who,task:id,action,pid:process.pid,worktree:action === 'merge' && b.team.check_command ? 'work/.merge-' + id + '-' + process.pid : null,at:now()};
  const deadline = Date.now() + shortWait;
  let busy = '';
  while (true) {
    if (frozen(b)) busy = '有人正在清理残留锁';
    else {
      try {
        save(lockFile(b),'lock',data,true);
        // 建好锁后再看一次清理标记：清理的人可能刚好开始，那就把刚建的锁退回去，等它清理完。
        if (!frozen(b)) return data;
        release(b,data);
        busy = '有人正在清理残留锁';
      } catch (error) {
        if (!(error instanceof Taken)) throw error;
        const lock = readLock(lockFile(b));
        if (!lock) busy = '锁刚被放开';
        else if (lock.broken) refuse('锁 board/locks/merge.json 内容损坏。确认没人在用后，请人或管理员运行 ' + command + 'unlock');
        else if (!alive(lock.pid)) {
          if (recover(b,who,lock)) continue;
          busy = '有人正在清理残留锁';
        } else if (lock.action === 'merge') {
          refuse(lock.member + ' 正在合并 ' + lock.task + '，合并期间别人不能' + actionName[action] + '。请等合并结束（可以先运行 ' + command + 'wait --me ' + who + '）再重新运行刚才的命令');
        } else busy = lock.member + ' 正在' + actionName[lock.action] + ' ' + lock.task;
      }
    }
    if (Date.now() > deadline) refuse(busy + '，锁一直没放开。请稍后重新运行刚才的命令；一直这样就运行 ' + command + 'check 并告诉人');
    pause(50);
  }
}
/** 只删自己的锁：人中途解锁后，别人可能已经拿了新锁。 @param {Board} b @param {{pid:number,at:string}} data */
export function release(b,data) {
  if (same(readLock(lockFile(b)),data)) fs.rmSync(lockFile(b),{force:true});
}
/** 拿着锁做一件短事。 @template T @param {Board} b @param {string} who @param {string} id @param {Action} action @param {() => T} fn @returns {T} */
export function hold(b,who,id,action,fn) {
  const lock = acquire(b,who,id,action);
  try { return fn(); }
  finally { release(b,lock); }
}
/** 人或管理员解锁：删掉残留的锁（内容损坏的也删）、清理被打断留下的 recover.json 和所有合并临时工作树。
 * 持锁进程还在时不删，除非用 --pid 指明就是要解这个进程的锁（确认它卡住了，或者进程号被别的程序重用了）。
 * @param {Board} b @param {string} who @param {number|null} pid */
export function unlock(b,who,pid) {
  if (who !== 'human' && who !== b.manager) refuse('只有人或管理员能解锁，请告诉人');
  const parts = [];
  const old = readLock(recoverFile(b));
  if (old) {
    if (!old.broken && alive(old.pid)) refuse('有人正在清理残留锁（进程 ' + old.pid + '），请稍后再运行 ' + command + 'unlock --me ' + who);
    fs.rmSync(recoverFile(b),{force:true});
    parts.push('删除了清理中断留下的 recover.json');
  }
  const marker = mark(b,who,null);
  if (!marker) refuse('有人刚开始清理残留锁，请稍后再运行 ' + command + 'unlock --me ' + who);
  try {
    // 标记建好以后，别人拿不到新锁；这时读到的锁就是要处理的那一份。
    const text = raw(lockFile(b)), lock = parse(text);
    if (lock && !lock.broken && alive(lock.pid) && lock.pid !== pid) {
      refuse(lock.member + ' ' + actionName[lock.action] + ' ' + lock.task + ' 的持锁进程 ' + lock.pid + ' 还在运行，没有解锁。确认它卡住了（或者这个进程号已经被别的程序重用）后，运行 ' + command + 'unlock --me ' + who + ' --pid ' + lock.pid);
    }
    const temps = fs.existsSync(b.path('work')) ? entries(b.path('work')).filter(e => tempName.test(e.name)).map(e => 'work/' + e.name) : [];
    if (lock && raw(lockFile(b)) === text) {
      fs.rmSync(lockFile(b),{force:true});
      parts.push(lock.broken ? '删除了内容损坏的锁' : '解除了 ' + lock.member + ' ' + actionName[lock.action] + ' ' + lock.task + ' 时拿的锁（进程 ' + lock.pid + '）');
    }
    for (const rel of temps) removeTemp(b,rel);
    if (temps.length) parts.push('删掉了合并临时目录');
  } finally { unmark(b,marker); }
  console.log(parts.length ? '已' + parts.join('，') : '没有锁，也没有残留的合并临时目录，不用解');
}
