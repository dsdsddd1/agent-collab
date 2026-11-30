// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { alive, command, describe, entries, now, read, refuse, save, Taken } from './files.mjs';
import { branch, dirty, git, head, invoke, pathKey, person, runCheck, worktrees } from './git.mjs';
import { matches } from './glob.mjs';
import { checkDependencies, cleanup, verifyWork } from './tasks.mjs';
import { issues } from './schema.mjs';
/** @typedef {import('./board.mjs').Board} Board */
/** @typedef {ReturnType<Board['task']>} Task */

/*
 * 合并做法（main/ 自始至终不会停在合并到一半的状态）：
 * 1. 拿合并锁。
 * 2. 用 git merge-tree 在后台算出「主分支 + 任务分支」的合并结果；有冲突就停。
 * 3. 合并结果相对主分支改动的文件必须全在任务卡 paths 里。
 * 4. 用 commit-tree 把结果压成一个提交（父提交只有主分支当前提交），不跑任何提交钩子。
 * 5. 有检查命令时，在一次性的临时工作树里检出这个提交跑检查，跑完删掉临时工作树。
 * 6. 重新读任务卡和审查意见再核对一遍，然后让 main/ 快进到这个提交；主分支在这期间动过就快进不了，什么都不改。
 * 7. 任务分支的完整历史留在 refs/collab/<任务号>，写合并记录，删任务工作树和分支，放锁。
 */

/** @param {Board} b */
const lockPath = b => b.path('board/locks/merge.json');
/** @param {string} main */
const pending = main => invoke(main,['rev-parse','--verify','--quiet','MERGE_HEAD']).status === 0;
const tempName = /^\.merge-T-[0-9]{3,}-[0-9]+$/;

/** 读合并锁。内容坏了（手改坏了）也返回，方便人或管理员清理。
 * @param {Board} b @returns {any} */
function readLock(b) {
  const file = lockPath(b);
  if (!fs.existsSync(file)) return null;
  try {
    const data = JSON.parse(read(file));
    return issues('lock',data).length ? {broken:true} : data;
  } catch { return {broken:true}; }
}
/** 删掉合并用的临时工作树。它只装着检查命令跑出来的东西，可以强删。
 * @param {Board} b @param {string|null|undefined} rel */
function removeTemp(b,rel) {
  if (!rel) return;
  const name = path.basename(rel);
  if (!tempName.test(name) || path.dirname(rel) !== 'work') return;
  const dir = b.path('work',name);
  if (worktrees(b.main).has(pathKey(dir))) invoke(b.main,['worktree','remove','--force','--',dir]);
  if (fs.existsSync(dir)) fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  invoke(b.main,['worktree','prune']);
}
/** 持锁进程已经不在了：删掉它留下的临时工作树和锁。
 * 读锁和动手之间锁可能被别人换掉，换了就不动；就算误删了别人的锁，main/ 只接受从原提交出发的快进，也不会被弄坏。
 * @param {Board} b @param {any} lock */
function recover(b,lock) {
  const again = readLock(b);
  if (!again || again.pid !== lock.pid || again.at !== lock.at) return;
  removeTemp(b,lock.worktree);
  fs.rmSync(lockPath(b),{force:true});
}
/** @param {Board} b @param {string} who */
export function unlock(b,who) {
  if (who !== 'human' && who !== b.manager) refuse('只有人或管理员能解锁，请告诉人');
  const lock = readLock(b);
  const temps = fs.existsSync(b.path('work')) ? entries(b.path('work')).filter(e => tempName.test(e.name)).map(e => 'work/' + e.name) : [];
  if (!lock && !temps.length) { console.log('没有合并锁，也没有残留的合并临时目录，不用解'); return; }
  for (const rel of temps) removeTemp(b,rel);
  fs.rmSync(lockPath(b),{force:true});
  if (lock?.broken) console.log('已删除内容损坏的合并锁' + (temps.length ? '和残留的合并临时目录' : ''));
  else if (lock) console.log('已解除 ' + lock.member + ' 合并 ' + lock.task + ' 时留下的锁' + (alive(lock.pid) ? '（持锁进程 ' + lock.pid + ' 还在运行，请确认它不是真的在合并）' : '') + (temps.length ? '，并删掉了合并临时目录' : ''));
  else console.log('已删掉残留的合并临时目录');
}
/** @param {Board} b @param {string} who @param {string} id */
function lockMerge(b,who,id) {
  const lock = readLock(b);
  if (lock?.broken) refuse('合并锁 board/locks/merge.json 内容损坏，确认没人在合并后请人或管理员运行 unlock');
  if (lock) {
    if (alive(lock.pid)) refuse(lock.member + ' 正在合并 ' + lock.task + '，请稍后再运行 ' + command + 'merge ' + id + ' --me ' + who);
    console.error('提醒：上次 ' + lock.member + ' 合并 ' + lock.task + ' 时被中途打断，现在清掉它留下的锁和临时目录（main/ 没被动过）。');
    recover(b,lock);
  }
  const data = {member:who,task:id,pid:process.pid,worktree:b.team.check_command ? 'work/.merge-' + id + '-' + process.pid : null,at:now()};
  try { save(lockPath(b),'lock',data,true); }
  catch (error) {
    if (error instanceof Taken) refuse('有人刚刚开始合并，请稍后再运行 ' + command + 'merge ' + id + ' --me ' + who);
    throw error;
  }
  return data;
}
/** 合并成功后清理工作树和分支；删不掉只提醒，不算失败。
 * @param {Board} b @param {Task} t @param {string} sha */
function tidy(b,t,sha) {
  try { cleanup(b,t,sha); return true; }
  catch (error) {
    console.error('提醒：' + t.id + ' 已合并，但工作树或分支没删掉：' + describe(error) + '\n处理后（例如关掉占用 work/' + t.id + ' 的程序）重新运行 ' + command + 'merge ' + t.id + ' --me <编号> 再清理。');
    return false;
  }
}
/** 主分支上已经有这个任务提交的压缩提交吗（上次在快进之后、写记录之前被打断）。
 * @param {Board} b @param {string} id @param {string} sha */
function published(b,id,sha) {
  const out = git(b.main,'log','-F','--grep=Collab-Head: ' + sha,'--format=%H%x00%(trailers:key=Collab-Task,valueonly,separator=)%x00%(trailers:key=Collab-Head,valueonly,separator=)%x00','refs/heads/' + b.team.main_branch);
  for (const row of out.split('\n')) {
    const [commit,task,headSha] = row.split('\0').map(x => x.trim());
    if (commit && task === id && headSha === sha) return commit;
  }
  return null;
}
/** @param {Board} b @param {string} id @param {string} who */
export function merge(b,id,who) {
  const t = b.task(id);
  if (t.merged) {
    if (!b.canMerge(who,t.owner) && who !== b.manager) refuse(id + ' 已经合并过了');
    if (tidy(b,t,t.merged.head)) console.log(id + ' 早已合并，工作树和分支已清理干净');
    return;
  }
  if (who === b.manager) refuse('管理员不合并任务，只能对已合并的任务重跑清理');
  if (!b.canMerge(who,t.owner)) refuse((b.team.mode === 'lead' ? '主控模式只有主控 ' + b.team.lead : '讨论模式只有做这个任务的 ' + t.owner) + ' 或人能合并 ' + id + '，请运行 ' + command + 'next --me ' + who + ' 看你该做什么');
  if (t.state !== 'approved') refuse('当前提交未获足够批准，请运行 ' + command + 'status 并重新交付或审查');
  const sha = /** @type {string} */ (t.current);
  const mainRef = 'refs/heads/' + b.team.main_branch;
  const lock = lockMerge(b,who,id);
  /** 合并不成：合并人不是领取人时，以合并人身份写一条修改意见，让领取人去处理。 @param {string} reason @returns {never} */
  const fail = reason => {
    const notes = reason.slice(-19000) + '\n请领取人在自己的工作树里处理（和主分支冲突时运行 git merge ' + b.team.main_branch + '），提交后重新交付。';
    if (who !== t.owner) save(t.file('review-' + who + '.json'),'review',{task:id,reviewer:who,verdict:'changes',head:sha,notes,at:now()});
    refuse('合并没做成，main/ 没有变化。' + notes);
  };
  try {
    const done = published(b,id,sha);
    if (done) {
      console.error('提醒：上次合并 ' + id + ' 已经更新了主分支，只是没来得及写记录，现在补上。');
      record(b,t,who,sha,done);
      return;
    }
    checkDependencies(b,t);
    verifyWork(b,t);
    if (dirty(t.work).length || head(t.work) !== sha) refuse('工作树有未交付的改动，请领取人在 work/' + id + ' 里提交后重新交付');
    if (branch(b.main) !== b.team.main_branch || dirty(b.main).length || pending(b.main)) refuse('main/ 不在主分支上、有未提交的改动或有没完成的合并，请人检查 git -C main status');
    const base = head(b.main,mainRef);
    const attempt = invoke(b.main,['merge-tree','--write-tree','--name-only','--no-messages','-z',base,sha]);
    const fields = attempt.stdout.split('\0');
    if (attempt.status === 1) fail('和主分支冲突，冲突文件：' + fields.slice(1).filter(Boolean).join('、'));
    if (attempt.status !== 0) refuse('Git 算不出合并结果：' + (attempt.stderr || attempt.stdout).trim());
    const tree = fields[0].trim();
    const files = git(b.main,'diff-tree','-r','--name-only','--no-renames','-z',base,tree).split('\0').filter(Boolean);
    if (!files.length) refuse(id + ' 合进主分支后没有任何改动，不用合并；如果任务已经没必要，请取消它');
    const outside = files.filter(f => !t.card.paths.some(p => matches(p,f)));
    if (outside.length) fail('改动超出任务卡 paths：' + outside.join('、'));
    const author = person(b.main,/** @type {string} */ (t.owner)), committer = person(b.main,who);
    // commit-tree 不跑任何提交钩子，提交里只有上面核对过的这棵树。
    const made = invoke(b.main,['commit-tree',tree,'-p',base,'-m',id + '：' + t.card.title,'-m',t.owner + ' 完成，' + who + ' 合并。',
      '-m','Collab-Task: ' + id + '\nCollab-Head: ' + sha],{GIT_AUTHOR_NAME:author.name,GIT_AUTHOR_EMAIL:author.email,GIT_COMMITTER_NAME:committer.name,GIT_COMMITTER_EMAIL:committer.email});
    if (made.status !== 0) refuse('Git 建不了合并提交：' + (made.stderr || made.stdout).trim());
    const commit = made.stdout.trim();
    if (b.team.check_command && lock.worktree) {
      const dir = b.path(lock.worktree);
      let failure = '';
      try {
        // 关掉项目自带的 git 钩子：这个目录只用来跑检查，不该被项目钩子影响（钩子目录指向一个不存在的地方）。
        git(b.main,'-c','core.hooksPath=' + b.path('board','locks','.no-hooks'),'worktree','add','--detach','--quiet','--',dir,commit);
        try { runCheck(dir,b.team.check_command); }
        catch (error) { failure = describe(error); }
      } finally { removeTemp(b,lock.worktree); }
      if (failure) fail(failure);
    }
    // 最终复核：检查期间任务卡、审查意见、任务分支都可能变了。
    const fresh = b.task(id);
    if (fresh.state !== 'approved' || fresh.current !== sha) refuse('合并期间 ' + id + ' 有了新的审查意见或新提交，这次合并取消，main/ 没有变化；请运行 ' + command + 'status');
    const narrowed = files.filter(f => !fresh.card.paths.some(p => matches(p,f)));
    if (narrowed.length) fail('合并期间任务卡 paths 改了，这些改动不在范围内：' + narrowed.join('、'));
    if (head(b.main,mainRef) !== base || dirty(b.main).length) refuse('合并期间 main/ 被改动了，这次合并取消；请人检查 git -C main status');
    // 只接受从 base 出发的快进；主分支动过就失败，什么都不改。
    git(b.main,'merge','--ff-only','--quiet',commit);
    record(b,t,who,sha,commit);
  } finally {
    // 只删自己的锁：人中途解锁后别人可能已经拿了新锁。
    if (readLock(b)?.pid === process.pid) fs.rmSync(lockPath(b),{force:true});
  }
}
/** @param {Board} b @param {Task} t @param {string} who @param {string} sha @param {string} commit */
function record(b,t,who,sha,commit) {
  git(b.main,'update-ref','refs/collab/' + t.id,sha);
  try { save(t.file('merged.json'),'merged',{task:t.id,merged_by:who,head:sha,commit,at:now()},true); }
  catch (error) { if (!(error instanceof Taken)) throw error; }
  console.log('已合并 ' + t.id + ' 到 ' + b.team.main_branch + '，提交 ' + commit + '（任务分支的完整历史留在 refs/collab/' + t.id + '）');
  if (tidy(b,t,sha)) console.log('工作树 work/' + t.id + ' 和分支 collab/' + t.id + ' 已删除');
}
