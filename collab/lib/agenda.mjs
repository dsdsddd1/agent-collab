// @ts-check
import { automatic, busy, compactTime } from './board.mjs';
import { optional } from './files.mjs';
import { command } from './files.mjs';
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
  const lock = optional(b.path('board/locks/merge.json'),'lock');
  return {mode:b.team.mode,members:b.team.members,lead:b.team.lead ?? null,main_branch:b.team.main_branch,merge_lock:lock,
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
  const lines = [(s.mode === 'lead' ? '主控模式，主控 ' + s.lead : '讨论模式') + '，成员 ' + s.members.join('、') + '，主分支 ' + s.main_branch];
  if (s.merge_lock) lines.push('正在合并：' + s.merge_lock.member + ' 合并 ' + s.merge_lock.task + '（' + s.merge_lock.at + ' 开始）');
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
/** @param {Board} b @param {string} me */
export function next(b,me) {
  const s = snapshot(b);
  /** @type {{kind:string,task?:string,topic?:string,text:string,command:string}[]} */
  const actions = [];
  function action(kind,t,text,cmd) {
    actions.push({kind,...(t.id.startsWith('T-') ? {task:t.id} : {topic:t.id}),text,command:cmd});
  }
  for (const t of s.tasks) {
    const card = 'board/tasks/' + t.id + '/task.json', folder = 'work/' + t.id;
    const run = (verb,args = '') => command + verb + ' ' + t.id + ' --me ' + me + args;
    for (const n of t.notes) {
      if (n.header.kind === 'question' && (n.header.to ?? b.team.lead ?? t.card.created_by) === me &&
        !t.notes.some(later => later.author === me && later.time > n.time)) {
        action('answer',t,'回复 ' + n.author + ' 的提问：board/tasks/' + t.id + '/notes/' + n.name + (b.team.mode === 'lead' || me === 'human' ? '；要放宽改动范围就先用 task edit 改 paths' : ''),run('note',' --kind answer --to ' + n.author + ' "<回复>"'));
      }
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
    if (s.deciding(t) === me) action('decide',t,'为 ' + t.id + ' 拍板：读 ' + file + ' 和 board/topics/' + t.id + '/ 里的发言，采纳一个方案或写下结论', command + 'decide ' + t.id + ' --me ' + me + ' [--proposal <方案号>] [--summary "<结论>"]');
    if (t.missing.includes(me)) {
      const first = t.round === 1;
      action('say',t,'阅读 ' + file + '，参加第 ' + t.round + ' 轮：' + (first ? '自己独立写一份方案（写完前不读别人第 1 轮的发言），或弃权' : '先读 board/topics/' + t.id + '/ 里前几轮的发言，再支持、反对、提出修订版或弃权'),
        command + 'say ' + t.id + ' --me ' + me + (first ? ' --stance propose --file board/drafts/' + me + '/<草稿>.md' : ' --stance <support|object|propose|pass> [--on <方案号>] [--file board/drafts/' + me + '/<草稿>.md]'));
    }
  }
  const order = ['answer','merge','review','fix','decide','say','continue','claim','assign'];
  // 人只处理发给他的提问和交给他的拍板，其他事留给成员。
  const mine = me === 'human' ? actions.filter(a => a.kind === 'answer' || a.kind === 'decide') : actions;
  mine.sort((a,b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return {me,actions:mine};
}
/** @param {ReturnType<typeof next>} data */
export const nextText = data => data.actions.map((a,i) => (i + 1) + '. ' + a.text + '\n   ' + a.command).join('\n') ||
  '暂无待办。没事可做时运行 ' + command + 'wait --me ' + data.me;
