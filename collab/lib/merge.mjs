// @ts-check
import { command, describe, now, refuse, save, Taken } from './files.mjs';
import { branch, dirty, git, head, invoke, noHooks, person, published, runCheck } from './git.mjs';
import { matches } from './glob.mjs';
import { acquire, release, removeTemp } from './locks.mjs';
import { checkDependencies, cleanup, verifyWork } from './tasks.mjs';
/** @typedef {import('./board.mjs').Board} Board */
/** @typedef {ReturnType<Board['task']>} Task */

/*
 * 合并做法（main/ 自始至终不会停在合并到一半的状态）：
 * 1. 拿锁（全队一把，见 locks.mjs）。合并期间别人不能审查、改任务卡、取消任务，也不能合并别的任务。
 * 2. 用 git merge-tree 在后台算出「主分支 + 任务分支」的合并结果；有冲突就停。
 * 3. 合并结果相对主分支改动的文件必须全在任务卡 paths 里。
 * 4. 用 commit-tree 把结果压成一个提交（父提交只有主分支当前提交），不跑任何钩子。
 * 5. 有检查命令时，在一次性的临时工作树里检出这个提交跑检查，跑完删掉临时工作树。
 * 6. 重新读任务卡和审查意见再核对一遍，然后让 main/ 快进到这个提交（不跑钩子、不碰被忽略的文件）；
 *    主分支在这期间动过就快进不了，什么都不改。快进后核对主分支确实停在这个提交上。
 * 7. 任务分支的完整历史留在 refs/collab/<任务号>，写合并记录，放锁，删任务工作树和分支。
 */

/** @param {string} main */
const pending = main => invoke(main,['rev-parse','--verify','--quiet','MERGE_HEAD']).status === 0;

/** 合并成功后清理工作树和分支；删不掉只提醒，不算失败。
 * @param {Board} b @param {Task} t @param {string} sha */
function tidy(b,t,sha) {
  try { cleanup(b,t,sha); return true; }
  catch (error) {
    console.error('提醒：' + t.id + ' 已合并，但工作树或分支没删掉：' + describe(error) + '\n处理后（例如关掉占用 work/' + t.id + ' 的程序）重新运行 ' + command + 'merge ' + t.id + ' --me <编号> 再清理。');
    return false;
  }
}
/** @param {Board} b @param {string} id @param {string} who */
export function merge(b,id,who) {
  const first = b.task(id);
  if (first.merged) {
    if (!b.canMerge(who,first.owner) && who !== b.manager) refuse(id + ' 已经合并过了');
    if (tidy(b,first,first.merged.head)) console.log(id + ' 早已合并，工作树和分支已清理干净');
    return;
  }
  if (who === b.manager) refuse('管理员不合并任务，只能对已合并的任务重跑清理；主分支上已有提交、只差记录的，请告诉能合并的人运行 merge');
  if (!b.canMerge(who,first.owner)) refuse((b.team.mode === 'lead' ? '主控模式只有主控 ' + b.team.lead : '讨论模式只有做这个任务的 ' + first.owner) + ' 或人能合并 ' + id + '，请运行 ' + command + 'next --me ' + who + ' 看你该做什么');
  const lock = acquire(b,who,id,'merge');
  /** @type {null|(() => void)} */
  let after = null;
  try { after = mergeLocked(b,id,who,lock); }
  finally { release(b,lock); }
  after?.();
}
/** 拿着锁做合并。返回放锁之后要做的清理。
 * @param {Board} b @param {string} id @param {string} who @param {ReturnType<typeof acquire>} lock @returns {() => void} */
function mergeLocked(b,id,who,lock) {
  // 拿到锁以后重新读：等锁期间别人可能已经合并、取消或改了这个任务。
  const t = b.task(id);
  if (t.merged) return () => { if (tidy(b,t,t.merged.head)) console.log(id + ' 刚被合并过了，工作树和分支已清理干净'); };
  const mainRef = 'refs/heads/' + b.team.main_branch;
  // 上次合并已经快进了主分支、只是没来得及写记录：只补记录。任务后来被标成取消也照样补，主分支上的事实为准。
  const done = t.claim ? published(b.main,b.team.main_branch,id,t.claim.base) : null;
  if (done) {
    console.error('提醒：主分支上已经有 ' + id + ' 的合并提交 ' + done.commit + '（上次合并在写记录之前被打断），现在补上记录。');
    // 合并人记原来做合并的那个人（提交里写着）；提交里没写或对不上权限时，记现在补记录的人。
    const original = done.by === 'human' || b.canMerge(done.by,t.owner) ? done.by : who;
    return record(b,t,original,done.head,done.commit);
  }
  if (t.state !== 'approved') refuse('当前提交未获足够批准，请运行 ' + command + 'status 并重新交付或审查');
  const sha = /** @type {string} */ (t.current);
  /** 合并不成：合并人不是领取人时，以合并人身份写一条修改意见，让领取人去处理。 @param {string} reason @returns {never} */
  const fail = reason => {
    const notes = reason.slice(-19000) + '\n请领取人在自己的工作树里处理（和主分支冲突时运行 git merge ' + b.team.main_branch + '），提交后重新交付。';
    if (who !== t.owner) save(t.file('review-' + who + '.json'),'review',{task:id,reviewer:who,verdict:'changes',head:sha,notes,at:now()});
    refuse('合并没做成，main/ 没有变化。' + notes);
  };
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
  // commit-tree 不跑任何钩子，提交里只有上面核对过的这棵树。
  const made = invoke(b.main,['commit-tree',tree,'-p',base,'-m',id + '：' + t.card.title,'-m',t.owner + ' 完成，' + who + ' 合并。',
    '-m','Collab-Task: ' + id + '\nCollab-Head: ' + sha + '\nCollab-Merged-By: ' + who],{GIT_AUTHOR_NAME:author.name,GIT_AUTHOR_EMAIL:author.email,GIT_COMMITTER_NAME:committer.name,GIT_COMMITTER_EMAIL:committer.email});
  if (made.status !== 0) refuse('Git 建不了合并提交：' + (made.stderr || made.stdout).trim());
  const commit = made.stdout.trim();
  if (b.team.check_command && lock.worktree) {
    const dir = b.path(lock.worktree);
    let failure = '';
    try {
      // 这个目录只用来跑检查，不跑项目自带的 git 钩子。
      git(b.main,...noHooks(b.root),'worktree','add','--detach','--quiet','--',dir,commit);
      try { runCheck(dir,b.team.check_command); }
      catch (error) { failure = describe(error); }
    } finally { removeTemp(b,lock.worktree); }
    if (failure) fail(failure);
  }
  // 最终复核：检查期间分支可能有了新提交；任务卡和审查意见在拿锁时就不会再变，这里一并再读一次。
  const fresh = b.task(id);
  if (fresh.state !== 'approved' || fresh.current !== sha) refuse('合并期间 ' + id + ' 有了新的审查意见或新提交，这次合并取消，main/ 没有变化；请运行 ' + command + 'status');
  const narrowed = files.filter(f => !fresh.card.paths.some(p => matches(p,f)));
  if (narrowed.length) fail('合并期间任务卡 paths 改了，这些改动不在范围内：' + narrowed.join('、'));
  if (head(b.main,mainRef) !== base || branch(b.main) !== b.team.main_branch || dirty(b.main).length || pending(b.main)) refuse('合并期间 main/ 被改动了，这次合并取消；请人检查 git -C main status');
  // 只接受从 base 出发的快进：主分支动过就失败，什么都不改。
  // 不跑钩子；不按分支设置改成压缩合并；不自动暂存；main/ 里被忽略的文件会被覆盖就停下。
  const ff = invoke(b.main,[...noHooks(b.root),'merge','--ff-only','--no-squash','--no-autostash','--no-overwrite-ignore','--quiet',commit]);
  if (ff.status !== 0) refuse('main/ 快进失败，没有写合并记录：' + (ff.stderr || ff.stdout).trim() + '\n请人检查 git -C main status；main/ 里被忽略的文件挡路时，挪走后重新运行 ' + command + 'merge ' + id + ' --me ' + who);
  if (head(b.main,mainRef) !== commit || head(b.main) !== commit) refuse('快进后主分支没有停在合并提交 ' + commit + ' 上，没有写合并记录；请人检查 git -C main status，处理后重新运行 ' + command + 'merge ' + id + ' --me ' + who);
  return record(b,t,who,sha,commit);
}
/** 写合并记录，返回放锁之后要做的清理。
 * @param {Board} b @param {Task} t @param {string} who @param {string} sha @param {string} commit @returns {() => void} */
function record(b,t,who,sha,commit) {
  git(b.main,...noHooks(b.root),'update-ref','refs/collab/' + t.id,sha);
  try { save(t.file('merged.json'),'merged',{task:t.id,merged_by:who,head:sha,commit,at:now()},true); }
  catch (error) { if (!(error instanceof Taken)) throw error; }
  console.log('已合并 ' + t.id + ' 到 ' + b.team.main_branch + '，提交 ' + commit + '（任务分支的完整历史留在 refs/collab/' + t.id + '）');
  // 删工作树可能要删很多被忽略的文件，放锁之后再做，不耽误别人。
  return () => { if (tidy(b,t,sha)) console.log('工作树 work/' + t.id + ' 和分支 collab/' + t.id + ' 已删除'); };
}
