// @ts-check
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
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
 * - 旧版本用的单个 board/locks/recover.json 也当作清理标记看待。
 *
 * 锁和标记里记着写它的环境（host）和进程实例（instance）：
 * - 进程死活只能在同一个环境里判断（Windows 和 WSL、不同容器互相看不到对方的进程）。
 *   遇到别的环境写的锁或标记，一律拒绝，不当成残留去清理。一个团队文件夹只在一个环境里用。
 * - 人或管理员用 unlock --pid 接管进程还在的锁或标记，只在能证明这个进程号已经换了一个进程（被别的程序重用）时才接管；
 *   证明靠进程实例，不靠比较时间（系统校时会让时间对不上）。它可能就是当初那个命令时不接管，要先结束它：
 *   卡住的命令一旦恢复，会接着当自己还拿着锁做下去。
 */
export const actionName = {merge:'合并', claim:'领取', progress:'报进度', review:'审查', edit:'改任务卡', cancel:'取消', recover:'清理残留锁'};
/** @param {Board} b */
const lockFile = b => b.path('board/locks/merge.json');
export const markerName = /^recover(-[0-9]+-[0-9a-f]{8})?\.json$/;
export const tempName = /^\.merge-T-[0-9]{3,}-[0-9]+$/;
const shortWait = 10000, readWait = 3000;

/** 同步等一会儿（命令是同步写的，这里不值得改成异步）。 @param {number} ms */
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);

/** Linux 上用开机批次和进程启动时的 ticks 标识一个进程实例，不受改系统时间影响。查不到返回 null。 @param {number} pid */
function linuxId(pid) {
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat','utf8');
    const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim();
    return /^[0-9]+$/.test(ticks) && boot ? 'linux:' + boot + ':' + ticks : null;
  } catch { return null; }
}
/** 写锁的环境：机器名、系统，Linux 上再加进程号命名空间。 */
export const hostId = (() => {
  let space = '';
  try { space = '/' + fs.readlinkSync('/proc/self/ns/pid'); } catch {}
  return os.hostname() + '/' + process.platform + space;
})();
/** 本进程的实例标识。Windows、macOS 用 Node 启动完成的时刻：同一个进程的系统创建时间一定不晚于它，进程号换给别的程序后创建时间一定晚于它。 */
const instance = (process.platform === 'linux' ? linuxId(process.pid) : null) ?? 'time:' + Math.round(performance.timeOrigin);
/** 进程的启动时间（毫秒），查不到返回 null。只在人工接管时用，慢一点没关系。 @param {number} pid */
function startTime(pid) {
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('powershell',['-NoProfile','-NonInteractive','-Command','([DateTimeOffset](Get-Process -Id ' + pid + ' -ErrorAction Stop).StartTime).ToUnixTimeMilliseconds()'],{encoding:'utf8',windowsHide:true,timeout:30000});
      const ms = Number(r.stdout.trim());
      return r.status === 0 && Number.isFinite(ms) && ms > 0 ? ms : null;
    }
    const r = spawnSync('ps',['-o','lstart=','-p',String(pid)],{encoding:'utf8',env:{...process.env,LC_ALL:'C'}});
    const ms = Date.parse(r.stdout.trim());
    return r.status === 0 && Number.isFinite(ms) ? ms : null;
  } catch { return null; }
}
/** 进程 pid 现在是不是锁里记的那个进程实例：true 是同一个，false 进程号已经换了进程，null 判断不了。
 * @param {number} pid @param {unknown} id */
function sameInstance(pid,id) {
  if (typeof id !== 'string') return null;
  if (id.startsWith('linux:')) {
    const current = linuxId(pid);
    return current === null ? null : current === id;
  }
  if (id.startsWith('time:')) {
    // 同一个进程：系统记下的创建时间一定早于 Node 启动完成时取的 timeOrigin，Node 启动再慢也一样。
    // 进程号换给了别的程序：新进程是原来那个命令退出之后才创建的，一定晚于原来的 timeOrigin。
    // 只有明显更晚（留一秒余量：ps 只精确到秒）才算换了进程；拿不准就当同一个，不接管。
    const started = startTime(pid);
    return started === null ? null : started <= Number(id.slice(5)) + 1000;
  }
  return null;
}
/** 锁或标记是不是别的环境写的（那边的进程这里看不到）。没记环境的按本环境算。 @param {any} l */
const foreign = l => !!l && !l.broken && !l.unreadable && typeof l.host === 'string' && l.host !== hostId;
/** @param {any} l @param {string} what */
const foreignText = (l,what) => what + '是另一个环境（' + l.host + '）里的命令写的，这里（' + hostId + '）看不到那边的进程，判断不了它还在不在，不能动它。一个团队文件夹只能在一个环境里用：请回到那个环境里运行命令；那边已经没有命令在跑了，就在那个环境里运行 ' + command + 'unlock';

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
/** 现在立着的清理标记。读的时候刚好被删掉的不算；一直读不了的记成 unreadable，当作立着。 @param {Board} b @returns {Marker[]} */
function markers(b) {
  const dir = b.path('board/locks');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => markerName.test(name)).sort().map(name => {
    const file = path.join(dir,name);
    let data;
    try { data = readLock(file); }
    catch (error) { data = {unreadable:'读不了 board/locks/' + name + '：' + describe(error)}; }
    return {file,rel:'board/locks/' + name,data};
  }).filter(m => m.data);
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
  const data = {member:who,task,action:'recover',pid:process.pid,worktree:null,at:now(),host:hostId,instance};
  const name = 'recover-' + process.pid + '-' + randomBytes(4).toString('hex') + '.json';
  /** @type {Marker} */
  const own = {file:b.path('board/locks',name),rel:'board/locks/' + name,data};
  save(own.file,'lock',data,true);
  try { return fn(own); }
  finally { fs.rmSync(own.file,{force:true}); }
}
/** 有没有清理标记立着。有读不了、别的环境写的、进程已经不在或内容坏了的，就拒绝：要人或管理员处理。 @param {Board} b */
function frozen(b) {
  const found = markers(b);
  for (const m of found) {
    if (m.data.unreadable) refuse(m.data.unreadable);
    if (foreign(m.data)) refuse(foreignText(m.data,'清理标记 ' + m.rel + ' '));
    if (m.data.broken || !alive(m.data.pid)) refuse('上次清理残留锁时被打断，留下了 ' + m.rel + '。确认没人在用后，请人或管理员运行 ' + command + 'unlock');
  }
  return found.length > 0;
}
/** 合并的锁（或看不出用途的坏锁）要清之前，先看 git 是不是还在改主分支：持锁的命令被强行结束时，它启动的 git 可能还在跑。
 * git 正在改主分支时会建 index.lock、HEAD.lock 或主分支的 .lock。还在就返回要等的原因，没有返回 null。
 * 自动清理和人工 unlock 都用它。 @param {Board} b @param {any} lock @returns {string|null} */
function gitBusy(b,lock) {
  if (!lock.broken && lock.action !== 'merge') return null;
  const dir = path.join(b.main,'.git');
  const busy = ['index.lock','HEAD.lock','refs/heads/' + b.team.main_branch + '.lock'].map(name => path.join(dir,name)).filter(file => fs.existsSync(file));
  if (!busy.length) return null;
  return (lock.broken ? '锁内容损坏' : '上次合并 ' + lock.task + ' 的命令已经不在了') + '，但 git 还在改主分支（' + busy.map(f => path.relative(b.root,f).split(path.sep).join('/')).join('、') + ' 还在），先不清这把锁。等 git 做完再试；如果确认没有 git 在运行，那是 git 自己的残留锁文件，请人检查 git -C main status 后删掉它再试';
}
/** 持锁进程已经不在了：立着自己的标记，删掉它留下的临时工作树和锁（只删读到的那一份）。
 * 合并的锁要先确认 git 没在改主分支：持锁的命令被强行结束时，它启动的 git 可能还在跑，几毫秒后才把主分支更新完。
 * 返回 null 表示处理过了；返回字符串表示现在不能清，要等。
 * @param {Board} b @param {string} who @param {any} lock @returns {string|null} */
function recover(b,who,lock) {
  const busy = gitBusy(b,lock);
  if (busy) return busy;
  guarded(b,who,lock.task,() => {
    if (!same(readLock(lockFile(b)),lock)) return;
    console.error('提醒：上次 ' + lock.member + ' ' + actionName[lock.action] + ' ' + lock.task + ' 时被中途打断，现在清掉它留下的锁' + (lock.worktree ? '和临时目录' : '') + '。');
    removeTemp(b,lock.worktree);
    fs.rmSync(lockFile(b),{force:true});
  });
  return null;
}
/** 拿锁。被短操作拿着、或有人正在清理时等一会儿再试；被合并拿着就拒绝；持锁进程已经不在就先清理再拿。
 * @param {Board} b @param {string} who @param {string} id @param {Action} action */
export function acquire(b,who,id,action) {
  const data = {member:who,task:id,action,pid:process.pid,worktree:action === 'merge' && b.team.check_command ? 'work/.merge-' + id + '-' + process.pid : null,at:now(),host:hostId,instance};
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
        else if (foreign(lock)) refuse(foreignText(lock,'锁 board/locks/merge.json '));
        else if (!alive(lock.pid)) {
          const wait = recover(b,who,lock);
          if (!wait) continue;
          busy = wait;
        } else if (lock.action === 'merge') {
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

/** 人工接管：锁或标记能不能删。能删返回 null，不能删返回原因。
 * 别的环境写的不删；进程还在的，必须用 --pid 指明，并且能证明这个进程号已经换了一个进程，才删。
 * @param {any} l @param {string} what @param {number|null} pid @param {string} who @returns {string|null} */
function blocker(l,what,pid,who) {
  if (l.unreadable) return l.unreadable;
  if (foreign(l)) return foreignText(l,what) + '；那个环境已经没有了的话，确认没有命令在跑后由人手动删掉这个文件';
  if (l.broken || !alive(l.pid)) return null;
  if (l.pid !== pid) return what + '的进程 ' + l.pid + ' 还在运行（' + l.at + ' 开始），没有删。它多半还在做事，请稍后用 ' + command + 'status 再看。命令卡住了就先结束它（进程不在了就能解）；如果确认当初那个命令早就退出了、进程号 ' + l.pid + ' 被别的程序占着，运行 ' + command + 'unlock --me ' + who + ' --pid ' + l.pid;
  const current = sameInstance(l.pid,l.instance);
  if (current === false) return null;
  return what + '没有删：' + (current ? '进程 ' + l.pid + ' 就是当初那个命令，还在运行' : '判断不了进程 ' + l.pid + ' 是不是当初那个命令') + '，不能接管（它要是恢复运行，会接着当自己还拿着锁做下去）。请先结束这个进程、确认它已经退出，再运行 ' + command + 'unlock --me ' + who;
}
/** 人或管理员解锁：删掉残留的锁（内容损坏的也删）、被打断的清理留下的标记、合并临时工作树和目录已经不在的工作树登记。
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
      try { fs.rmSync(m.file,{force:true}); }
      catch (error) { blocked.push('删不掉 ' + m.rel + '：' + describe(error)); continue; }
      parts.push('删除了' + (m.data.broken ? '内容损坏的 ' : '清理中断留下的 ') + m.rel);
    }
    /** @type {string|null} */
    let text = null;
    try { text = raw(lockFile(b)); }
    catch (error) { blocked.push('读不了 board/locks/merge.json：' + describe(error)); return; }
    const lock = parse(text);
    const why = lock && (blocker(lock,lock.broken ? '锁 ' : lock.member + ' ' + actionName[lock.action] + ' ' + lock.task + ' 时拿的锁',pid,who) ?? gitBusy(b,lock));
    // 锁还被人拿着时，合并临时目录可能就是它正在用的，一起留着。
    if (why) { blocked.push(why); return; }
    const temps = fs.existsSync(b.path('work')) ? entries(b.path('work')).filter(e => tempName.test(e.name)).map(e => 'work/' + e.name) : [];
    if (lock && raw(lockFile(b)) === text) {
      fs.rmSync(lockFile(b),{force:true});
      parts.push(lock.broken ? '删除了内容损坏的锁' : '解除了 ' + lock.member + ' ' + actionName[lock.action] + ' ' + lock.task + ' 时拿的锁（进程 ' + lock.pid + '）');
    }
    for (const rel of temps) removeTemp(b,rel);
    if (temps.length) parts.push('删掉了合并临时目录');
    // 目录已经被删、Git 里还登记着的工作树（中途被打断留下的），清掉登记。
    const before = worktrees(b.main);
    const pruned = invoke(b.main,['worktree','prune']);
    if (pruned.status !== 0) { blocked.push('git worktree prune 失败：' + (pruned.stderr || pruned.stdout).trim()); return; }
    const after = worktrees(b.main);
    const gone = [...before.keys()].filter(key => !after.has(key)).length;
    if (gone) parts.push('清掉了 ' + gone + ' 条目录已经不在的工作树登记');
  });
  if (parts.length) console.log('已' + parts.join('，'));
  if (blocked.length) refuse(blocked.join('\n'));
  if (!parts.length) console.log('没有锁，也没有残留的合并临时目录，不用解');
}
