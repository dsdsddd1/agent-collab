// @ts-check
import fs from 'node:fs';
import { alive, command, describe, now, optional, refuse, save, Taken } from './files.mjs';
import { branch, dirty, git, head, identity, invoke, runCheck } from './git.mjs';
import { checkDependencies, cleanup, verifyWork } from './tasks.mjs';
/** @typedef {import('./board.mjs').Board} Board */

/** @param {string} main */
const pending = main => invoke(main,['rev-parse','--verify','--quiet','MERGE_HEAD']).status === 0;
/** 撤销 main 里没完成的合并，删掉锁。只在确认持锁进程已不在、或人要求解锁时调用。
 * @param {Board} b @param {any} lock */
function recover(b,lock) {
  const file = b.path('board/locks/merge.json');
  const again = optional(file,'lock');
  // 读锁和动手之间锁可能已被别人清掉并重新拿走，换了就不动。
  if (!again || again.pid !== lock.pid || again.at !== lock.at) return;
  if (pending(b.main)) {
    if (branch(b.main) !== b.team.main_branch) refuse('main/ 里没完成的合并不在主分支上，请由人检查 git -C main status');
    git(b.main,'merge','--abort');
  }
  fs.rmSync(file,{force:true});
}
/** @param {Board} b @param {string} who */
export function unlock(b,who) {
  if (who !== 'human' && who !== b.manager) refuse('只有人或管理员能解锁，请告诉人');
  const lock = optional(b.path('board/locks/merge.json'),'lock');
  if (!lock) { console.log('没有合并锁，不用解'); return; }
  recover(b,lock);
  console.log('已解除 ' + lock.member + ' 合并 ' + lock.task + ' 时留下的锁' + (alive(lock.pid) ? '（持锁进程 ' + lock.pid + ' 仍在运行，请确认它不是真的在合并）' : '') + '，main/ 里没完成的合并也已撤销');
}
/** @param {Board} b @param {string} who @param {string} id */
function lockMerge(b,who,id) {
  const file = b.path('board/locks/merge.json');
  const lock = optional(file,'lock');
  if (lock) {
    if (alive(lock.pid)) refuse(lock.member + ' 正在合并 ' + lock.task + '，请稍后再运行 ' + command + 'merge ' + id + ' --me ' + who);
    console.error('提醒：上次 ' + lock.member + ' 合并 ' + lock.task + ' 时被中途打断，现在撤销那次没完成的合并并清掉残留的锁。');
    recover(b,lock);
  }
  try { save(file,'lock',{member:who,task:id,pid:process.pid,at:now()},true); }
  catch (error) {
    if (error instanceof Taken) refuse('有人刚刚开始合并，请稍后再运行 ' + command + 'merge ' + id + ' --me ' + who);
    throw error;
  }
}
/** 合并已经成功后清理工作树和分支；删不掉只提醒，不算失败。
 * @param {Board} b @param {ReturnType<Board['task']>} t */
function tidy(b,t) {
  try { cleanup(b,t,true); return true; }
  catch (error) {
    console.error('提醒：' + t.id + ' 已合并，但工作树或分支没删掉：' + describe(error) + '\n处理后（例如关掉占用 work/' + t.id + ' 的程序）重新运行 ' + command + 'merge ' + t.id + ' --me <编号> 再清理。');
    return false;
  }
}
/** @param {Board} b @param {string} id @param {string} who */
export function merge(b,id,who) {
  const t = b.task(id);
  if (t.merged && who === b.manager) {
    if (tidy(b,t)) console.log(id + ' 早已合并，工作树和分支已清理干净');
    return;
  }
  if (who === b.manager) refuse('管理员不合并任务，只能对已合并的任务重跑清理');
  if (!b.canMerge(who,t.owner)) refuse((b.team.mode === 'lead' ? '主控模式只有主控 ' + b.team.lead : '讨论模式只有做这个任务的 ' + t.owner) + ' 或人能合并 ' + id + '，请运行 ' + command + 'next --me ' + who + ' 看你该做什么');
  if (!t.merged && t.state !== 'approved') refuse('当前提交未获足够批准，请运行 ' + command + 'status 并重新交付或审查');
  if (t.merged) {
    if (tidy(b,t)) console.log(id + ' 早已合并，工作树和分支已清理干净');
    return;
  }
  const file = b.path('board/locks/merge.json');
  lockMerge(b,who,id);
  let keepLock = false;
  try {
    checkDependencies(b,t);
    verifyWork(b,t);
    if (dirty(t.work).length || head(t.work) !== t.current) refuse('工作树有未交付改动，请在工作树运行 git status 并重新交付');
    if (branch(b.main) !== b.team.main_branch || dirty(b.main).length || pending(b.main)) refuse('主工作区不在主分支或不干净，请由人检查 git -C main status');
    const sha = /** @type {string} */ (t.current);
    const base = head(b.main);
    const subject = '合并协作任务 ' + id + ' (' + sha + ')';
    const actor = identity(b.main,who);
    let mergedBy = who;
    if (invoke(b.main,['merge-base','--is-ancestor',sha,base]).status === 0) {
      // 上次进程可能在 commit 与发布 merged.json 之间退出。只接受可验证的本工具提交。
      const [parents, message, trailer] = git(b.main,'show','-s','--format=%P%n%s%n%(trailers:key=Collab-Actor,valueonly)',base).trimEnd().split('\n');
      if (parents.split(' ').length !== 2 || parents.split(' ')[1] !== sha || subject !== message || !b.canMerge(b.member(trailer),t.owner)) refuse('分支已进入主分支，但无法确认合并记录，请核对 git -C main log');
      mergedBy = trailer;
    } else {
      try {
        const attempt = invoke(b.main,[...actor,'merge','--no-ff','--no-commit','--no-edit',sha]);
        if (attempt.status !== 0) {
          const files = git(b.main,'diff','--name-only','--diff-filter=U','-z').split('\0').filter(Boolean);
          refuse('合并失败，' + (files.length ? '冲突文件 ' + files.join('、') : attempt.stderr.trim()));
        }
        if (!pending(b.main)) refuse('Git 未进入待提交合并，请检查 git -C main status');
        const tree = git(b.main,'write-tree').trim();
        runCheck(b.main,b.team.check_command);
        if (git(b.main,'write-tree').trim() !== tree || git(b.main,'diff','--name-only','-z') || git(b.main,'ls-files','--others','--exclude-standard','-z')) refuse('检查期间主工作区发生额外改动，请检查 git -C main status');
        if (head(t.work) !== sha || dirty(t.work).length) refuse('检查期间任务工作树变化，请重新交付');
        git(b.main,...actor,'commit','-m',subject,'-m',t.card.title + '（' + t.owner + ' 完成）','-m','Collab-Actor: ' + who);
      } catch (error) {
        if (pending(b.main)) {
          try { git(b.main,'merge','--abort'); }
          catch (abortError) {
            keepLock = true;
            refuse('合并无法安全撤销，已保留恢复锁；请由人检查 git -C main status 后重试 merge。' + describe(abortError));
          }
        }
        const instruction = '请领取人在自己的工作树运行 git merge ' + b.team.main_branch + '，修正后重新交付。';
        const notes = describe(error).slice(-19500) + '\n' + instruction;
        if (who !== t.owner) save(t.file('review-' + who + '.json'),'review',{task:id,reviewer:who,verdict:'changes',head:sha,notes,at:now()});
        refuse(notes);
      }
    }
    save(t.file('merged.json'),'merged',{task:id,merged_by:mergedBy,head:sha,commit:head(b.main),at:now()},true);
    console.log('已合并 ' + id + ' 到 ' + b.team.main_branch + '，提交 ' + head(b.main));
    if (tidy(b,t)) console.log('工作树 work/' + id + ' 和分支 collab/' + id + ' 已删除');
  } finally {
    // 只删自己的锁：人中途解锁后别人可能已经拿了新锁。
    if (!keepLock && optional(file,'lock')?.pid === process.pid) fs.rmSync(file,{force:true});
  }
}
