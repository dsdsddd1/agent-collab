// @ts-check
import fs from 'node:fs';
import { alive, command, describe, now, optional, refuse, save, transaction } from './files.mjs';
import { branch, dirty, git, head, identity, invoke, runCheck } from './git.mjs';
import { checkDependencies, cleanup, verifyWork } from './tasks.mjs';
/** @typedef {import('./board.mjs').Board} Board */

const pending = main => invoke(main,['rev-parse','--verify','--quiet','MERGE_HEAD']).status === 0;
/** @param {Board} b */
export function clearStale(b) {
  const file = b.path('board/locks/merge.json');
  const lock = optional(file,'lock');
  if (!lock) return;
  if (alive(lock.pid)) refuse('合并锁由活动进程 ' + lock.pid + ' 持有，请稍后运行 ' + command + 'status 再试');
  if (pending(b.main)) {
    if (branch(b.main) !== b.team.main_branch) refuse('残留合并位于意外分支，请由人检查 git -C main status');
    git(b.main,'merge','--abort');
  }
  fs.unlinkSync(file);
}
/** 同一任务的另一个 merge 也应立即看到正在使用的锁。
 * @param {Board} b */
export function rejectLiveMerge(b) {
  const lock = optional(b.path('board/locks/merge.json'),'lock');
  if (lock && alive(lock.pid)) refuse('进程 ' + lock.pid + ' 正在合并，请稍后运行 ' + command + 'status');
}
/** @param {Board} b @param {string} id @param {string} who */
export function merge(b,id,who) {
  const t = b.task(id);
  if (!b.canMerge(who,t.owner)) refuse('没有合并权限，请运行 ' + command + 'next --me ' + who);
  if (!t.merged && t.state !== 'approved') refuse('当前提交未获足够批准，请运行 ' + command + 'status 并重新交付或审查');
  const file = b.path('board/locks/merge.json');
  transaction(b.root,'merge-slot',() => {
    clearStale(b);
    save(file,'lock',{task:id,member:who,pid:process.pid,at:now()},true);
  });
  let keepLock = false;
  try {
    if (t.merged) { cleanup(b,t,true); console.log('已检查并清理 ' + id); return; }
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
        git(b.main,...actor,'commit','-m',subject,'-m','Collab-Actor: ' + who);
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
    cleanup(b,t,true);
    console.log('已合并 ' + id + '，提交 ' + head(b.main));
  } finally { if (!keepLock) transaction(b.root,'merge-slot',() => fs.unlinkSync(file)); }
}
