// @ts-check
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { alive, command, describe, entries, hasCode, now, read, refuse, save, Taken } from './files.mjs';
import { invoke, pathKey, worktrees } from './git.mjs';
import { issues } from './schema.mjs';
/** @typedef {import('./board.mjs').Board} Board */
/** @typedef {'merge'|'claim'|'progress'|'review'|'edit'|'cancel'} Action */
/** @typedef {{file:string,rel:string,data:any}} Marker */

/*
 * 全队只有一把锁 board/locks/merge.json，拿到的人才能做：
 * - merge 从头拿到尾（要跑检查命令，可能好几分钟）；
 * - claim、progress、review、task edit、task cancel 只在读状态、写记录的那一下拿。
 * 这样合并的最后核对和快进之间，不会有人插进来领取、改进度、写审查意见、改任务卡或取消任务。
 * 锁被这些短操作拿着时等一会儿再试（最多 10 秒）；被合并拿着就直接拒绝，等合并完再来。
 *
 * 清理标记 board/locks/recover-<进程号>-<随机数>.json：
 * - 名字只属于立它的那个命令，用完由它自己删掉。谁也不会删到别人立着的标记。
 * - 只要有清理标记立着，谁也不算拿到锁：拿锁的人建好锁之后先看有没有清理标记，有就把刚建的锁退回去等；
 *   没有，再核对一次锁还是自己那份，才算拿到。
 * - 除了持锁人放自己拿到的锁，任何人删锁（清理残留锁、人工解锁、退回刚建的锁）都要先立好自己的标记，
 *   删完再撤。标记立着的这段时间里别人新建的锁，都会被它的主人看到标记后自己退回，所以就算删到了，
 *   也不会出现两个人同时持锁；已经拿到锁的人，它的锁不会被删。
 * - 清理标记的进程已经不在了，说明清理本身被打断：命令一律拒绝，等人或管理员 unlock。
 *
 * 人或管理员用 unlock --pid 接管进程还在的锁或标记，只在能证明这个进程是在锁或标记写下之后才启动的
 * （进程号被别的程序重用了）时才接管。它可能就是当初那个命令时不接管，要先结束它：
 * 卡住的命令一旦恢复，会接着当自己还拿着锁做下去。
 */
export const actionName = {merge:'合并', claim:'领取', progress:'报进度', review:'审查', edit:'改任务卡', cancel:'取消', recover:'清理残留锁'};
/** @param {Board} b */
const lockFile = b => b.path('board/locks/merge.json');
export const markerName = /^recover-[0-9]+-[0-9a-f]{8}\.json$/;
export const tempName = /^\.merge-T-[0-9]{3,}-[0-9]+$/;
const shortWait = 10000, readWait = 3000;

/** 同步等一会儿（命令是同步写的，这里不值得改成异步）。 @param {number} ms */
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);

/** 读锁或标记的原文，不存在返回 null。
 * Windows 上文件正在被删、或被杀毒软件之类的程序占着时会读不了：等一会儿再读，一直读不了就拒绝，不当成不存在。
 * @param {string} file */
function raw(file) {
  const deadline = Date.now() + readWait;
  while (true) {
    try { return read(file); }
    catch (error) {
      if (hasCode(error,'ENOENT')) return null;
      if (!hasCode(error,'EBUSY') && !hasCode(error,'EPERM')) throw error;
      if (Date.now() > deadline) refuse('暂时读不了 board/locks/' + path.basename(file) + '（' + describe(error) + '），可能被杀毒软件、备份或同步程序占着。请稍后重新运行刚才的命令');
      pause(50);
    }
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
/** 现在立着的清理标记。读的时候刚好被删掉的不算。 @param {Board} b @returns {Marker[]} */
function markers(b) {
  const dir = b.path('board/locks');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => markerName.test(name)).sort()
    .map(name => ({file:path.join(dir,name), rel:'board/locks/' + name, data:readLock(path.join(dir,name))}))
    .filter(m => m.data);
}
/** 给 status 看的清理标记。 @param {Board} b */
export const currentMarkers = b => markers(b).map(m => ({file:m.rel,...m.data}));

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
/** 立着自己的清理标记做一件事，做完撤掉。名字只属于这一次，别人删不到它。
 * @template T @param {Board} b @param {string} who @param {string|null} task @param {(own:Marker) => T} fn @returns {T} */
function guarded(b,who,task,fn) {
  const data = {member:who,task,action:'recover',pid:process.pid,worktree:null,at:now()};
  const name = 'recover-' + process.pid + '-' + randomBytes(4).toString('hex') + '.json';
  /** @type {Marker} */
  const own = {file:b.path('board/locks',name),rel:'board/locks/' + name,data};
  save(own.file,'lock',data,true);
  try { return fn(own); }
  finally { fs.rmSync(own.file,{force:true}); }
}
/** 有没有清理标记立着。有进程已经不在或内容坏了的，就拒绝：清理被打断了，要人或管理员 unlock。 @param {Board} b */
function frozen(b) {
  const found = markers(b);
  for (const m of found) if (m.data.broken || !alive(m.data.pid)) refuse('上次清理残留锁时被打断，留下了 ' + m.rel + '。确认没人在用后，请人或管理员运行 ' + command + 'unlock');
  return found.length > 0;
}
/** 持锁进程已经不在了：立着自己的标记，删掉它留下的临时工作树和锁（只删读到的那一份）。
 * @param {Board} b @param {string} who @param {any} lock */
function recover(b,who,lock) {
  guarded(b,who,lock.task,() => {
    if (!same(readLock(lockFile(b)),lock)) return;
    console.error('提醒：上次 ' + lock.member + ' ' + actionName[lock.action] + ' ' + lock.task + ' 时被中途打断，现在清掉它留下的锁' + (lock.worktree ? '和临时目录' : '') + '。');
    removeTemp(b,lock.worktree);
    fs.rmSync(lockFile(b),{force:true});
  });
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
      let created = false;
      try { save(lockFile(b),'lock',data,true); created = true; }
      catch (error) {
        if (!(error instanceof Taken)) throw error;
        const lock = readLock(lockFile(b));
        if (!lock) busy = '锁刚被放开';
        else if (lock.broken) refuse('锁 board/locks/merge.json 内容损坏。确认没人在用后，请人或管理员运行 ' + command + 'unlock');
        else if (!alive(lock.pid)) { recover(b,who,lock); continue; }
        else if (lock.action === 'merge') {
          refuse(lock.member + ' 正在合并 ' + lock.task + '，合并期间别人不能' + actionName[action] + '。请等合并结束（可以先运行 ' + command + 'wait --me ' + who + '）再重新运行刚才的命令');
        } else busy = lock.member + ' 正在' + actionName[lock.action] + ' ' + lock.task;
      }
      if (created) {
        // 建好锁后：有清理标记立着就退回去等它清理完；没有，再核对锁还是自己那份（看之前可能被清理的人删了）。
        // 这一步出错（比如标记读不了）也要把刚建的锁退回去。
        let held = false;
        try { held = !frozen(b) && same(readLock(lockFile(b)),data); }
        finally { if (!held) guarded(b,who,id,() => release(b,data)); }
        if (held) return data;
        busy = '有人正在清理残留锁';
      }
    }
    if (Date.now() > deadline) refuse(busy + '，锁一直没放开。请稍后重新运行刚才的命令；一直这样就运行 ' + command + 'check 并告诉人');
    pause(50);
  }
}
/** 放锁：只删自己那一份。拿到锁以后别人不会删它（见文件开头），所以核对后直接删。
 * 退回没拿稳的锁时要先立好自己的清理标记再调用。 @param {Board} b @param {{pid:number,at:string}} data */
export function release(b,data) {
  if (same(readLock(lockFile(b)),data)) fs.rmSync(lockFile(b),{force:true});
}
/** 拿着锁做一件短事。 @template T @param {Board} b @param {string} who @param {string} id @param {Action} action @param {() => T} fn @returns {T} */
export function hold(b,who,id,action,fn) {
  const lock = acquire(b,who,id,action);
  try { return fn(); }
  finally { release(b,lock); }
}

/** 进程的启动时间（毫秒），查不到返回 null。只在人工解锁时用，慢一点没关系。 @param {number} pid */
function startTime(pid) {
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('powershell',['-NoProfile','-NonInteractive','-Command','([DateTimeOffset](Get-Process -Id ' + pid + ' -ErrorAction Stop).StartTime).ToUnixTimeMilliseconds()'],{encoding:'utf8',windowsHide:true,timeout:30000});
      const ms = Number(r.stdout.trim());
      return r.status === 0 && Number.isFinite(ms) && ms > 0 ? ms : null;
    }
    if (process.platform === 'linux') {
      const stat = fs.readFileSync('/proc/' + pid + '/stat','utf8');
      const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
      const boot = Number(/^btime (\d+)$/m.exec(fs.readFileSync('/proc/stat','utf8'))?.[1]);
      const hz = Number(spawnSync('getconf',['CLK_TCK'],{encoding:'utf8'}).stdout?.trim()) || 100;
      return Number.isFinite(ticks) && boot > 0 ? (boot + ticks / hz) * 1000 : null;
    }
    const r = spawnSync('ps',['-o','lstart=','-p',String(pid)],{encoding:'utf8',env:{...process.env,LC_ALL:'C'}});
    const ms = Date.parse(r.stdout.trim());
    return r.status === 0 && Number.isFinite(ms) ? ms : null;
  } catch { return null; }
}
/** 人工接管：持锁或立标记的进程还在时，能不能删。能删返回 null，不能删返回原因。
 * 必须用 --pid 指明这个进程，而且它要在锁或标记写下之后才启动（进程号被别的程序重用了），才证明当初的命令已经不在了。
 * 它可能就是当初那个命令时不接管：卡住的命令一旦恢复，会接着当自己还拿着锁做下去，要先结束它。
 * @param {any} l @param {string} what @param {number|null} pid @param {string} who @returns {string|null} */
function blocker(l,what,pid,who) {
  if (l.broken || !alive(l.pid)) return null;
  if (l.pid !== pid) return what + '的进程 ' + l.pid + ' 还在运行（' + l.at + ' 开始），没有删。它多半还在做事，请稍后用 ' + command + 'status 再看。如果确认当初那个命令早就退出了、进程号 ' + l.pid + ' 被别的程序占着，运行 ' + command + 'unlock --me ' + who + ' --pid ' + l.pid;
  const started = startTime(l.pid);
  // 留两秒余量：各平台查到的启动时间精度不同。
  if (started !== null && started > Date.parse(l.at) + 2000) return null;
  return what + '没有删：进程 ' + l.pid + (started === null ? ' 查不到启动时间' : ' 是在 ' + new Date(started).toISOString() + ' 启动的，早于它写下的时间') + '，可能就是当初那个命令，不能接管（它要是恢复运行，会接着当自己还拿着锁做下去）。请先结束这个进程、确认它已经退出，再运行 ' + command + 'unlock --me ' + who;
}
/** 人或管理员解锁：删掉残留的锁（内容损坏的也删）、被打断的清理留下的标记和合并临时工作树。
 * 自己先立好清理标记，这段时间里谁也拿不稳锁，删锁不会删到别人刚拿到的。每一样单独判断，能删的先删，删不了的最后一起说。
 * @param {Board} b @param {string} who @param {number|null} pid */
export function unlock(b,who,pid) {
  if (who !== 'human' && who !== b.manager) refuse('只有人或管理员能解锁，请告诉人');
  /** @type {string[]} */
  const parts = [], blocked = [];
  guarded(b,who,null,own => {
    for (const m of markers(b).filter(m => m.rel !== own.rel)) {
      const why = blocker(m.data,'清理标记 ' + m.rel + ' ',pid,who);
      if (why) { blocked.push(why); continue; }
      fs.rmSync(m.file,{force:true});
      parts.push('删除了' + (m.data.broken ? '内容损坏的 ' : '清理中断留下的 ') + m.rel);
    }
    const text = raw(lockFile(b)), lock = parse(text);
    const why = lock && blocker(lock,lock.member + ' ' + actionName[lock.action] + ' ' + lock.task + ' 时拿的锁',pid,who);
    // 锁还被人拿着时，合并临时目录可能就是它正在用的，一起留着。
    if (why) { blocked.push(why); return; }
    const temps = fs.existsSync(b.path('work')) ? entries(b.path('work')).filter(e => tempName.test(e.name)).map(e => 'work/' + e.name) : [];
    if (lock && raw(lockFile(b)) === text) {
      fs.rmSync(lockFile(b),{force:true});
      parts.push(lock.broken ? '删除了内容损坏的锁' : '解除了 ' + lock.member + ' ' + actionName[lock.action] + ' ' + lock.task + ' 时拿的锁（进程 ' + lock.pid + '）');
    }
    for (const rel of temps) removeTemp(b,rel);
    if (temps.length) parts.push('删掉了合并临时目录');
  });
  if (parts.length) console.log('已' + parts.join('，'));
  if (blocked.length) refuse(blocked.join('\n'));
  if (!parts.length) console.log('没有锁，也没有残留的合并临时目录，不用解');
}
