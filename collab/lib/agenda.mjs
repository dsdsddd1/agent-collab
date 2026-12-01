// @ts-check
import path from 'node:path';
import { automatic, busy, compactTime } from './board.mjs';
import { check } from './check.mjs';
import { command } from './files.mjs';
import { actionName, currentLock, currentMarkers } from './locks.mjs';
/** @typedef {import('./board.mjs').Board} Board */
/** @typedef {ReturnType<Board['task']>} Task */
/** @typedef {ReturnType<Board['topic']>} Topic */
const states = {cancelled:'已取消', merged:'已合并', open:'待领取', working:'进行中', blocked:'卡住', ready:'待审查', changes:'要修改', approved:'可合并'};
/** @param {string} n */
const who = n => n === 'human' ? '人' : n;
/** @param {string[]} names */
const people = names => names.length ? names.map(who).join('、') : '无';
/** @param {Board} b */
export function snapshot(b) {
  const tasks = b.ids('tasks').map(id => b.task(id));
  const topics = b.ids('topics').map(id => b.topic(id));
  const available = b.team.members.filter(p => !tasks.some(t => t.owner === p && busy(t.state)));
  const deps = t => t.card.after.filter(id => !tasks.some(d => d.id === id && d.state === 'merged'));
  /** @param {Task} t */
  const reviewers = t => b.team.members.filter(who => b.canReview(who,t.owner) && !t.reviews.some(r => r.head === t.current && r.reviewer === who));
  const reply = t => t.notes.some(n => n.author !== t.owner && n.time > compactTime(t.progress.at));
  /** @param {Task} t */
  function waiting(t) {
    switch (t.state) {
      case 'open': return deps(t).length ? deps(t).flatMap(id => {
        const d = tasks.find(task => task.id === id);
        return d?.owner ? [d.owner] : [b.team.lead ?? 'human'];
      }) : b.team.mode === 'lead' ? [b.team.lead] : available;
      case 'approved': return [b.team.lead ?? t.owner];
      case 'ready': return reviewers(t);
      case 'working': case 'changes': return [t.owner];
      case 'blocked': {
        if (reply(t)) return [t.owner];
        const q = t.notes.filter(n => n.author === t.owner && n.header.kind === 'question').at(-1);
        return [q?.header.to ?? b.team.lead ?? t.card.created_by];
      }
      default: return [];
    }
  }
  /** @param {Topic} t */
  const deciding = t => t.completed === t.card.rounds && automatic(t.card.decider) ? 'human' :
    !automatic(t.card.decider) && t.completed > 0 ? t.card.decider : null;
  return {tasks,topics,available,deps,reviewers,reply,waiting,deciding};
}
/** @param {Board} b */
export function status(b) {
  const s = snapshot(b);
  // 锁坏了也照样出状态，方便人看到后去 unlock。
  const lock = currentLock(b), markers = currentMarkers(b);
  return {mode:b.team.mode,members:b.team.members,lead:b.team.lead ?? null,manager:b.manager,main_branch:b.team.main_branch,merge_lock:lock,recover_markers:markers,
    tasks:s.tasks.map(t => ({id:t.id,title:t.card.title,state:t.state,owner:t.owner,waiting_for:[...new Set(s.waiting(t))],dependencies_pending:s.deps(t)})),
    topics:s.topics.map(t => {
      const round = t.decision && !t.spoken.length && t.completed ? t.completed : t.round;
      const spoken = t.messages.filter(m => m.round === round).map(m => m.author);
      const missing = t.card.participants.filter(p => !spoken.includes(p));
      const decider = s.deciding(t);
      return {id:t.id,title:t.card.title,round,spoken,missing,decided:!!t.decision,decision:t.decision,
        waiting_for:t.decision ? [] : [...new Set([...t.missing,...(decider ? [decider] : [])])],decider};
    })};
}
/** @param {ReturnType<typeof status>} s */
export function statusText(s) {
  const lines = [(s.mode === 'lead' ? '主控模式，主控 ' + s.lead : '讨论模式') + '，成员 ' + s.members.join('、') + (s.manager ? '，管理员 ' + s.manager : '') + '，主分支 ' + s.main_branch];
  if (s.merge_lock?.broken) lines.push('锁：board/locks/merge.json 内容损坏，确认没人在用后由人或管理员运行 unlock');
  else if (s.merge_lock) lines.push('锁：' + who(s.merge_lock.member) + ' 正在' + actionName[s.merge_lock.action] + ' ' + s.merge_lock.task + '（' + s.merge_lock.at + ' 开始）');
  for (const m of s.recover_markers) {
    if (m.unreadable) lines.push('清理标记：' + m.file + ' 暂时读不了（' + m.unreadable + '）');
    else if (m.broken) lines.push('清理标记：' + m.file + ' 内容损坏，确认没人在用后由人或管理员运行 unlock');
    else lines.push('清理标记：' + who(m.member) + ' 正在清理残留锁（' + m.file + '，进程 ' + m.pid + '，' + m.at + ' 开始），这时谁也拿不到锁；进程不在了就要人或管理员运行 unlock');
  }
  lines.push('', '任务：');
  if (!s.tasks.length) lines.push('  还没有任务');
  for (const t of s.tasks) {
    const wait = t.waiting_for.length ? '，等 ' + people(t.waiting_for) : '';
    const deps = t.dependencies_pending.length ? '，要先合并 ' + t.dependencies_pending.join('、') : '';
    lines.push('  ' + t.id + ' ' + t.title + '：' + states[t.state] + (t.owner ? '，' + t.owner + ' 做' : '') + deps + wait);
  }
  lines.push('', '讨论：');
  if (!s.topics.length) lines.push('  还没有讨论');
  for (const t of s.topics) {
    const detail = t.decided ? '已有结论' + (t.decision?.proposal ? '，采纳 ' + t.decision.proposal : '') :
      '第 ' + t.round + ' 轮' + (t.missing.length ? '，等 ' + people(t.missing) + ' 发言' : '') + (t.decider ? '，等 ' + who(t.decider) + ' 拍板' : '');
    lines.push('  ' + t.id + ' ' + t.title + '：' + detail);
  }
  return lines.join('\n');
}
/** @typedef {{kind:string,task?:string,topic?:string,text:string,command:string}} Action */
/** 管理员的工作区在团队文件夹外面，给它的命令带完整路径。 @param {Board} b @param {string} me */
export const cliFor = (b,me) => me === b.manager ? 'node "' + path.join(b.root,'collab','cli.mjs').split(path.sep).join('/') + '" ' : command;

/** check 查出的问题，转成管理员能处理的待办。 @param {Board} b @param {string} me @param {string} cli */
function problems(b,me,cli) {
  const report = check(b.root);
  /** @type {Action[]} */
  const list = [];
  for (const [level,findings] of /** @type {const} */ ([['错误',report.errors],['提醒',report.warnings]])) {
    for (const f of findings) {
      const id = /T-[0-9]{3,}/.exec(f.where)?.[0];
      let cmd = cli + 'check', tip = '能用命令处理的就处理；是某个成员造成的，用 note 提醒他；处理不了的告诉人';
      if (f.where.startsWith('board/locks/') || /\.merge-T-/.test(f.where)) { cmd = cli + 'unlock --me ' + me; tip = '先用 status 确认没人真的在合并，再解锁'; }
      else if (id && f.message.includes('补上记录')) { cmd = cli + 'merge ' + id + ' --me <能合并的人>'; tip = '管理员不能合并，把这条命令交给' + (b.team.mode === 'lead' ? '主控' : '做这个任务的人') + '或人去运行'; }
      else if (id && f.message.includes('已合并，工作树或分支没删掉')) { cmd = cli + 'merge ' + id + ' --me ' + me; tip = '重跑清理'; }
      else if (id && f.message.includes('已取消，工作树没删掉')) { cmd = cli + 'task cancel ' + id + ' --me ' + me; tip = '重跑清理'; }
      else if (id && f.message.includes('领取被打断')) { cmd = cli + 'claim ' + id + (b.team.mode === 'lead' ? ' --me ' + b.team.lead + ' --for <成员>' : ' --me <成员>'); tip = '管理员不能领取任务，把这条命令交给' + (b.team.mode === 'lead' ? '主控' : '成员') + '或人去运行，或请人删掉残留工作树和分支'; }
      list.push({kind:'problem',...(id ? {task:id} : {}),text:'检查' + level + '：' + f.where + ' ' + f.message + '。' + tip,command:cmd});
    }
  }
  return list;
}
/** @param {Board} b @param {string} me */
export function next(b,me) {
  const manager = me === b.manager;
  /** @type {ReturnType<typeof snapshot>} */
  let s;
  try { s = snapshot(b); }
  catch (error) {
    // 协作记录坏了读不出全队状态时，管理员照样能拿到检查报告去处理。
    if (!manager) throw error;
    const cli = cliFor(b,me);
    return {me,actions:problems(b,me,cli),wait:cli + 'wait --me ' + me};
  }
  const cli = cliFor(b,me);
  /** @type {Action[]} */
  const actions = [];
  function action(kind,t,text,cmd) {
    actions.push({kind,...(t.id.startsWith('T-') ? {task:t.id} : {topic:t.id}),text,command:cmd});
  }
  for (const t of s.tasks) {
    const card = 'board/tasks/' + t.id + '/task.json', folder = 'work/' + t.id;
    const run = (verb,args = '') => cli + verb + ' ' + t.id + ' --me ' + me + args;
    for (const n of t.notes) {
      if (n.header.kind !== 'question') continue;
      const to = n.header.to ?? b.team.lead ?? t.card.created_by;
      // 回复由该回的人写才算回了（发给人的提问，人或管理员任何一个回都算）。
      // 回复写了 re 的，只算回了 re 指的那一条；没写 re 的，算回了这个人之前发给他的提问。
      const answerers = to === 'human' ? ['human', b.manager] : [to];
      if (t.notes.some(later => answerers.includes(later.author) && later.header.kind === 'answer' && later.time > n.time &&
        (later.header.re ? later.header.re === n.name : later.header.to === n.author))) continue;
      const file = 'board/tasks/' + t.id + '/notes/' + n.name;
      if (to === me) action('answer',t,'回复 ' + n.author + ' 的提问：' + file + (b.team.mode === 'lead' || me === 'human' ? '；要放宽改动范围就先用 task edit 改 paths' : ''),run('note',' --kind answer --re ' + n.name + ' "<回复>"'));
      else if (manager && to === 'human') action('relay',t,'把 ' + n.author + ' 发给人的提问转告人：' + file + '；拿到人的答复后照原意回复 ' + n.author + '，不要自己替人回答',run('note',' --kind answer --re ' + n.name + ' "<人的答复>"'));
    }
    if (t.state === 'approved' && !s.deps(t).length && b.canMerge(me,t.owner)) action('merge',t,t.id + ' 已批准，合并进主分支',run('merge'));
    if (['ready','changes'].includes(t.state) && s.reviewers(t).includes(me)) {
      action('review',t,'审查 ' + t.id + '：对照 ' + card + ' 的验收标准，看 git -C main diff ' + b.team.main_branch + '...collab/' + t.id + ' 和 board/tasks/' + t.id + '/progress.json 里的说明',run('review',' --verdict <approve|changes> --notes "<意见>"'));
    }
    if (me === t.owner && t.state === 'changes') {
      const names = t.reviews.filter(r => r.head === t.current && r.verdict === 'changes').map(r => 'board/tasks/' + t.id + '/review-' + r.reviewer + '.json');
      action('fix',t,'按 ' + people(names) + ' 里的意见，在 ' + folder + ' 修改并提交，然后重新交付（和主分支冲突时先在工作树里 git merge ' + b.team.main_branch + '）', run('progress',' --state ready --summary "<改了什么>"'));
    }
    if (me === t.owner && (t.state === 'working' || t.state === 'blocked' && s.reply(t))) action('continue',t,(t.state === 'blocked' ? '有新回复，看 board/tasks/' + t.id + '/notes/ 后' : '读 ' + card + ' 后') + '在 ' + folder + ' 里做 ' + t.id + '，只改 paths 允许的文件；做完提交并交付',run('progress',' --state ready --summary "<做了什么、怎么验证的>"'));
    if (t.state === 'open' && !s.deps(t).length) {
      if (b.team.mode === 'lead' && me === b.team.lead) action('assign',t,'读 ' + card + '，把 ' + t.id + ' 指派给合适的成员',run('claim',' --for <成员>'));
      if (b.team.mode === 'peer' && s.available.includes(me)) action('claim',t,'读 ' + card + '，合适就领取 ' + t.id,run('claim'));
    }
  }
  for (const t of s.topics.filter(t => !t.decision)) {
    const file = 'board/topics/' + t.id + '/topic.json';
    const decider = s.deciding(t);
    const decide = cli + 'decide ' + t.id + ' --me ' + me + ' [--proposal <方案号>] [--summary "<结论>"]';
    if (decider === me) action('decide',t,'为 ' + t.id + ' 拍板：读 ' + file + ' 和 board/topics/' + t.id + '/ 里的发言，采纳一个方案或写下结论',decide);
    else if (manager && decider === 'human') action('decide',t,t.id + (automatic(t.card.decider) ? ' 轮数用完仍没结论' : ' 指定由人拍板') + '：把 board/topics/' + t.id + '/ 里的各方案和' + (automatic(t.card.decider) ? '最后一轮' : '目前') + '的表态整理给人，问人怎么定，再照人的决定记下；不要自己替人拿主意',decide);
    if (t.missing.includes(me)) {
      const first = t.round === 1;
      action('say',t,'阅读 ' + file + '，参加第 ' + t.round + ' 轮：' + (first ? '自己独立写一份方案（写完前不读别人第 1 轮的发言），或弃权' : '先读 board/topics/' + t.id + '/ 里前几轮的发言，再支持、反对、提出修订版或弃权'),
        cli + 'say ' + t.id + ' --me ' + me + (first ? ' --stance propose --file board/drafts/' + me + '/<草稿>.md' : ' --stance <support|object|propose|pass> [--on <方案号>] [--file board/drafts/' + me + '/<草稿>.md]'));
    }
  }
  if (manager) actions.push(...problems(b,me,cli));
  const order = ['answer','relay','merge','review','fix','decide','problem','say','continue','claim','assign'];
  // 人只处理发给他的提问和交给他的拍板，其他事留给成员。
  const mine = me === 'human' ? actions.filter(a => a.kind === 'answer' || a.kind === 'decide') : actions;
  mine.sort((a,b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return {me,actions:mine,wait:cli + 'wait --me ' + me};
}
/** wait 用来判断"新的待办"。 @param {Action} a */
export const actionKey = a => JSON.stringify([a.kind,a.task ?? a.topic ?? '',a.text]);
/** @param {Action[]} actions */
export const listText = actions => actions.map((a,i) => (i + 1) + '. ' + a.text + '\n   ' + a.command).join('\n');
/** @param {ReturnType<typeof next>} data */
export const nextText = data => listText(data.actions) || '暂无待办。没事可做时运行 ' + data.wait;
