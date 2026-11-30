// @ts-check
import fs from 'node:fs';
import { compactTime, closed, busy } from './board.mjs';
import { claimDir, command, describe, input, markdown, now, refuse, save, Taken } from './files.mjs';
import { branch, dirty, git, head, invoke, outside, pathKey, published, runCheck, worktrees } from './git.mjs';
import { hold } from './locks.mjs';
import { overlaps } from './glob.mjs';
import { csv } from './options.mjs';

/** @typedef {import('./board.mjs').Board} Board */
/** @typedef {ReturnType<Board['task']>} Task */
/** @typedef {import('./options.mjs').Options} Options */

/** @param {Board} b @param {string[]} after @param {string} self */
function dependencies(b, after, self) {
  const todo = [...after], seen = new Set();
  while (todo.length) {
    const id = todo.pop();
    if (id === self) refuse('依赖形成循环，请修正 --after 并重试');
    if (seen.has(id)) continue;
    seen.add(id);
    todo.push(...b.task(/** @type {string} */ (id)).card.after);
  }
}
/** @param {Board} b @param {Options} o @param {string} who */
export function taskCard(b,o,who) {
  const add = o.action === 'task add';
  let id = add ? b.nextId('tasks') : o.id();
  const prev = add ? null : b.task(id);
  if (add && who === b.manager) refuse('管理员不建任务；任务由' + (b.team.mode === 'lead' ? '主控' : '成员按讨论结论') + '来建');
  if (add && b.team.mode === 'lead' && !b.canMerge(who,null)) refuse('只有主控或人能创建任务，请联系主控执行 task add');
  if (prev && (closed(prev.state) || (who !== 'human' && who !== prev.card.created_by))) refuse('只有建任务的人或人能编辑未结束的任务，请运行 ' + command + 'status');
  if (prev) unrecorded(b,prev,'改任务卡');
  const at = now();
  const card = {...(prev?.card ?? {id, source:o.get('source') || null, created_by:who, created_at:at}), updated_at:at};
  for (const key of ['title','goal']) if (add || o.has(key)) card[key] = o.need(key);
  if (add || o.has('paths')) card.paths = csv(o.need('paths'));
  if (add || o.has('accept')) card.accept = o.all('accept');
  if (add || o.has('after')) card.after = csv(o.get('after'));
  input('task',card);
  dependencies(b,card.after,id);
  if (b.team.mode === 'peer' && card.created_by !== 'human' && !card.source) refuse('讨论模式建任务需要 --source <已有结论的议题>，请运行 ' + command + 'status');
  if (card.source && !b.topic(card.source).decision) refuse('来源议题尚无结论，请先运行 ' + command + 'status');
  for (const other of b.ids('tasks').filter(t => t !== id).map(t => b.task(t))) {
    if (!closed(other.state) && other.card.paths.some(a => card.paths.some(p => overlaps(a,p)))) console.error('提醒：任务范围与 ' + other.id + ' 重叠，请核对分工。');
  }
  if (add) {
    // 先排他建目录占住编号，别人同时建任务时换下一个号。
    while (!claimDir(b.file('tasks',id))) {
      id = b.nextId('tasks');
      card.id = id;
    }
    // task.json 最后写：有了它别人才看得到这个任务，不会看到建了一半的。
    try {
      fs.mkdirSync(b.file('tasks',id,'notes'));
      save(b.file('tasks',id,'task.json'),'task',card,true);
    } catch (error) {
      fs.rmSync(b.file('tasks',id),{recursive:true,force:true});
      throw error;
    }
  } else save(b.file('tasks',id,'task.json'),'task',card);
  console.log('已保存任务 ' + id);
}
/** @param {Board} b @param {Task} t */
export function checkDependencies(b,t) {
  for (const dep of t.card.after) if (b.task(dep).state !== 'merged') refuse('前置任务 ' + dep + ' 尚未合并，请运行 ' + command + 'status');
}
/** @param {Board} b @param {Task} t */
export function verifyWork(b,t) {
  const expected = 'collab/' + t.id;
  if (worktrees(b.main).get(pathKey(t.work)) !== 'refs/heads/' + expected || !fs.existsSync(t.work) || branch(t.work) !== expected) refuse('工作树未登记或分支不符，请运行 ' + command + 'check');
}
/** 删任务工作树，只用 git 的安全删除（有未提交、未跟踪的文件，或文件被占用时 git 会拒绝）。
 * 删之前自己再查一遍未提交和未跟踪的文件：git 用的 status 会受用户设置影响（比如设了不显示未跟踪文件）。
 * 被 .gitignore 忽略的文件按规定是可以重新生成的，会一起删掉，删之前列出来。
 * branchAt 给了就删任务分支，但只在分支还指向这个提交时删（完整历史已留在 refs/collab/<任务号>）。
 * @param {Board} b @param {Task} t @param {string|null} branchAt */
export function cleanup(b,t,branchAt) {
  const ref = 'refs/heads/collab/' + t.id;
  const trees = worktrees(b.main);
  if (fs.existsSync(t.work) || trees.has(pathKey(t.work))) {
    verifyWork(b,t);
    const left = dirty(t.work);
    if (left.length) refuse('work/' + t.id + ' 里还有未提交或未跟踪的文件：' + left.slice(0,20).join('、') + (left.length > 20 ? ' 等 ' + left.length + ' 项' : '') + '。请领取人提交或删掉后再运行一次');
    const ignored = git(t.work,'status','--porcelain=v1','-z','--ignored','--untracked-files=normal').split('\0').filter(r => r.startsWith('!! ')).map(r => r.slice(3));
    git(b.main,'-c','status.showUntrackedFiles=all','worktree','remove','--',t.work);
    if (ignored.length) console.log('提醒：删工作树时一起删掉了这些被 .gitignore 忽略的文件：' + ignored.slice(0,20).join('、') + (ignored.length > 20 ? ' 等 ' + ignored.length + ' 项' : ''));
  }
  if (!branchAt || invoke(b.main,['show-ref','--verify','--quiet',ref]).status !== 0) return;
  git(b.main,'update-ref','-d',ref,branchAt);
}
/** 上次合并快进了主分支、没来得及写记录时，这个任务的记录不能再动，要先补记录。
 * @param {Board} b @param {Task} t @param {string} what */
export function unrecorded(b,t,what) {
  const done = t.claim && !t.merged ? published(b.main,b.team.main_branch,t.id,t.claim.base) : null;
  if (done) refuse(t.id + ' 已经合进主分支（提交 ' + done.commit + '），只是上次合并没来得及写记录，现在不能' + what + '。请能合并的人运行 ' + command + 'merge ' + t.id + ' 补上记录');
}
/** 取消任务：拿着锁记下取消（合并期间不能取消，取消的那一下也不会有人开始合并），放锁后再删工作树。
 * @param {Board} b @param {string} id @param {string} who */
export function cancel(b,id,who) {
  const t = hold(b,who,id,'cancel',() => {
    const t = b.task(id);
    const retry = who === b.manager && t.state === 'cancelled';
    if (t.merged || (!retry && ![t.card.created_by,b.team.lead,'human'].includes(who))) refuse('只有建任务的人、主控或人能取消未合并任务' + (who === b.manager ? '；管理员只能对已取消的任务重跑清理' : '') + '，请查看 ' + command + 'status');
    if (!t.cancelled) {
      unrecorded(b,t,'取消');
      // 取消单独记一个只建不改的文件，不改任务卡，免得和建任务的人同时写任务卡。
      try { save(t.file('cancelled.json'),'cancelled',{task:id,by:who,at:now()},true); }
      catch (error) { if (!(error instanceof Taken)) throw error; }
    }
    return t;
  });
  if (t.claim) cleanup(b,t,null);
  console.log('已取消 ' + id + '，已有任务分支会保留。');
}
/** 拿着锁领取：领取的同时不会有人取消这个任务，讨论模式下同一个成员也不会同时领到两个。
 * @param {Board} b @param {Options} o @param {string} who */
export function claim(b,o,who) {
  hold(b,who,o.id(),'claim',() => claimLocked(b,o,who));
}
/** @param {Board} b @param {Options} o @param {string} who */
function claimLocked(b,o,who) {
  const t = b.task(o.id());
  if (t.state !== 'open') refuse('任务已被领取或结束，请运行 ' + command + 'next --me ' + who);
  if (b.team.mode === 'lead' && (!b.canMerge(who,null) || !o.has('for'))) refuse('主控或人须用 claim ' + t.id + ' --for <成员> 指派');
  if (who === b.manager) refuse('管理员不领取也不指派任务');
  if (b.team.mode === 'peer' && o.has('for') && who !== 'human') refuse('讨论模式成员只能自己领取，请去掉 --for');
  const member = b.member(o.get('for',who),false);
  checkDependencies(b,t);
  const holding = b.team.mode === 'peer' ? b.ids('tasks').map(id => b.task(id)).find(other => busy(other.state) && other.owner === member) : null;
  if (holding) refuse(member + ' 手上的 ' + holding.id + ' 还没交付，交付后才能再领，请运行 ' + command + 'next --me ' + member);
  const base = head(b.main,'refs/heads/' + b.team.main_branch);
  const name = 'collab/' + t.id, ref = 'refs/heads/' + name;
  // 任务分支必须由这次领取新建。已经有同名分支（不是协作命令建的）就停下，免得建到一半失败时删了它。
  const exists = () => refuse('分支 ' + name + ' 已经存在，不是这次领取建的。请人检查 git -C main branch，把它改名或删掉后再领取');
  if (invoke(b.main,['show-ref','--verify','--quiet',ref]).status === 0) exists();
  const file = t.file('claim.json');
  save(file,'claim',{task:t.id, member, by:who, branch:name, base, at:now()},true);
  let created = false;
  try {
    // 「分支不存在才建」一步完成：建成了，这个分支就一定是这次建的。
    if (invoke(b.main,['update-ref',ref,base,'']).status !== 0) exists();
    created = true;
    git(b.main,'worktree','add','--',t.work,name);
    git(t.work,'config','--worktree','user.name',member);
    git(t.work,'config','--worktree','user.email',member + '@agents.invalid');
  } catch (error) {
    // 建到一半失败（比如项目的 post-checkout 钩子报错）时，回到领取前。工作树是这条命令几秒前刚建的，
    // 还停在 base 上，里面只有检出的文件和钩子生成的东西，没有任何人的工作，可以强删。
    if (created && worktrees(b.main).get(pathKey(t.work)) === ref && invoke(t.work,['rev-parse','HEAD']).stdout.trim() === base) {
      invoke(b.main,['worktree','remove','--force','--',t.work]);
      invoke(b.main,['worktree','prune']);
    }
    if (worktrees(b.main).has(pathKey(t.work))) {
      // 工作树删不掉（比如文件被占用）：保留领取记录，和磁盘上的工作树对得上，交给人处理。
      refuse('领取没完成：' + describe(error) + '\nwork/' + t.id + ' 已经建了但删不掉，领取记录保留。请人检查 work/' + t.id + ' 后决定继续做还是取消任务');
    }
    if (created) invoke(b.main,['update-ref','-d',ref,base]);
    fs.unlinkSync(file);
    throw error;
  }
  console.log((member === who ? member + ' 已领取 ' : '已把 ' + t.id + ' 指派给 ' + member + '：') + (member === who ? t.id + '，' : '') + '工作树 work/' + t.id + '，分支 collab/' + t.id);
}
/** @param {Board} b @param {Task} t */
export function delivery(b,t) {
  verifyWork(b,t);
  if (dirty(t.work).length) refuse('工作树有未提交或未跟踪文件，请在工作树运行 git status 并提交改动');
  const main = b.team.main_branch;
  if (Number(git(t.work,'rev-list','--count','refs/heads/' + main + '..HEAD')) < 1) refuse('任务分支没有新提交，请在工作树完成改动并运行 git commit');
  const bad = outside(t.work,main,t.card.paths);
  if (bad.length) refuse('改动越界，请恢复任务范围或请建任务的人运行 task edit 修订 paths：' + bad.join('、'));
  return head(t.work);
}
/** 报进度。检查命令可能很慢，在锁外跑；跑完拿着锁再核对一遍才写，合并的最后一步不会被插进来。
 * @param {Board} b @param {string} id @param {Options} o @param {string} who */
export function progress(b,id,o,who) {
  const state = o.need('state'), summary = o.get('summary');
  if (!['working','ready','blocked'].includes(state) || (state !== 'working' && !summary.trim())) refuse('请指定合法 --state；交付或卡住时必须给 --summary <说明>');
  /** @param {Task} t */
  const allowed = t => { if (closed(t.state) || who !== t.owner) refuse('只有未结束任务的领取人能报告进度，请运行 ' + command + 'status'); };
  const first = b.task(id);
  allowed(first);
  /** @type {string|null} */
  let current = null;
  if (state === 'ready') {
    current = delivery(b,first);
    runCheck(first.work,b.team.check_command);
  }
  hold(b,who,id,'progress',() => {
    const t = b.task(id);
    allowed(t);
    unrecorded(b,t,'报进度');
    if (state === 'ready' && delivery(b,t) !== current) refuse('检查期间提交发生变化，请重新运行 progress');
    const data = {task:id,member:who,state,head:current,summary,at:now()};
    input('progress',data);
    save(t.file('progress.json'),'progress',data);
  });
  console.log('已更新进度 ' + id);
}
/** @param {Board} b @param {Task} t @param {Options} o @param {string} who */
export function note(b,t,o,who) {
  const re = o.get('re');
  const question = re ? t.notes.find(n => n.name === re && n.header.kind === 'question') : null;
  if (re && !question) refuse('--re 要写本任务 notes/ 里一条提问的文件名，请查看 board/tasks/' + t.id + '/notes/');
  const to = b.member(o.get('to', question?.author ?? b.team.lead ?? t.card.created_by));
  const header = {kind:o.need('kind'),to,...(re ? {re} : {})};
  input('note',header);
  const body = o.body(b,who);
  if (!body.text.trim()) refuse('留言需要正文，请给文字或 --file <草稿>');
  fs.mkdirSync(t.file('notes'),{recursive:true});
  markdown(t.file('notes/' + compactTime(now()) + '-' + who + '.md'),'note',header,body.text);
  body.done();
  console.log('已给 ' + to + ' 留言，见 board/tasks/' + t.id + '/notes/');
}
/** @param {Board} b @param {Task} t @param {Options} o @param {string} who */
export function review(b,t,o,who) {
  if (b.team.mode === 'lead' && !b.canReview(who,t.owner)) refuse('主控模式只有主控 ' + b.team.lead + ' 或人能审查，请运行 ' + command + 'next --me ' + who + ' 看你该做什么');
  if (b.team.mode === 'peer' && who === t.owner) refuse('不能审查自己做的任务，请等其他成员审查，运行 ' + command + 'wait --me ' + who);
  if (!b.canReview(who,t.owner)) refuse(who + ' 不是成员，不能审查');
  unrecorded(b,t,'审查');
  if (!['ready','changes','approved'].includes(t.state)) refuse(t.id + ' 现在是「' + ({open:'待领取',working:'进行中',blocked:'卡住',merged:'已合并',cancelled:'已取消'})[t.state] + '」，交付之后才能审查（交付后又有新提交的，要等重新交付），请运行 ' + command + 'status');
  const body = o.body(b,who);
  const verdict = o.need('verdict');
  if (verdict === 'changes' && !body.text.trim()) refuse('要求修改时请用 --notes 或 --file 写明修改意见');
  const data = {task:t.id,reviewer:who,verdict,head:t.current,notes:body.text,at:now()};
  input('review',data);
  save(t.file('review-' + who + '.json'),'review',data);
  body.done();
  console.log('已记录 ' + t.id + ' 的审查意见');
}
