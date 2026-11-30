// @ts-check
import { automatic, closed, compactTime } from './board.mjs';
import { command } from './files.mjs';
/** @typedef {import('./board.mjs').Board} Board */
/** @typedef {ReturnType<Board['task']>} Task */
/** @typedef {ReturnType<Board['topic']>} Topic */
const states = {cancelled:'已取消', merged:'已合并', open:'待领取', working:'进行中', blocked:'卡住', ready:'待审查', changes:'要修改', approved:'可合并'};
const people = names => names.length ? names.join('、') : '无';
/** @param {Board} b */
export function snapshot(b) {
  const tasks = b.ids('tasks').map(id => b.task(id));
  const topics = b.ids('topics').map(id => b.topic(id));
  const available = b.team.members.filter(p => !tasks.some(t => t.owner === p && !closed(t.state)));
  const deps = t => t.card.after.filter(id => !tasks.some(d => d.id === id && d.state === 'merged'));
  /** @param {Task} t */
  const reviewers = t => [...b.team.members,'human'].filter(who => b.canReview(who,t.owner) && !t.reviews.some(r => r.head === t.current && r.reviewer === who));
  const reply = t => t.notes.some(n => n.author !== t.owner && n.time > compactTime(t.progress.at));
  /** @param {Task} t */
  function waiting(t) {
    switch (t.state) {
      case 'open': return deps(t).length ? deps(t).flatMap(id => {
        const d = tasks.find(task => task.id === id);
        return d?.owner ? [d.owner] : [b.team.lead ?? 'human'];
      }) : b.team.mode === 'lead' ? [b.team.lead] : available;
      case 'approved': return [b.team.lead ?? t.owner,'human'];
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
  return {mode:b.team.mode,members:b.team.members,main_branch:b.team.main_branch,
    tasks:s.tasks.map(t => ({id:t.id,title:t.card.title,state:t.state,owner:t.owner,waiting_for:[...new Set(s.waiting(t))],dependencies_pending:s.deps(t)})),
    topics:s.topics.map(t => {
      const round = t.decision && !t.spoken.length && t.completed ? t.completed : t.round;
      const spoken = t.messages.filter(m => m.round === round).map(m => m.author);
      const missing = t.card.participants.filter(p => !spoken.includes(p));
      const decider = s.deciding(t);
      return {id:t.id,title:t.card.title,round,spoken,missing,decided:!!t.decision,decision:t.decision,
        waiting_for:t.decision ? [] : [...new Set([...t.missing,...(decider ? [decider] : [])])]};
    })};
}
/** @param {ReturnType<typeof status>} s */
export function statusText(s) {
  return ['团队模式：' + (s.mode === 'lead' ? '主控' : '讨论') + '，主分支 ' + s.main_branch,
    ...s.tasks.map(t => t.id + ' ' + t.title + '｜' + states[t.state] + '｜领取人 ' + (t.owner ?? '无') + '｜等待 ' + people(t.waiting_for)),
    ...s.topics.map(t => t.id + ' ' + t.title + '｜第 ' + t.round + ' 轮｜已发言 ' + people(t.spoken) + '｜未发言 ' + people(t.missing) + '｜' + (t.decided ? '已有结论' : '等待 ' + people(t.waiting_for)))].join('\n');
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
        action('answer',t,'阅读 board/tasks/' + t.id + '/notes/' + n.name + '，答复 ' + n.author,run('note',' --kind answer --to ' + n.author + ' "<答复>"'));
      }
    }
    if (t.state === 'approved' && !s.deps(t).length && b.canMerge(me,t.owner)) action('merge',t,'核对 ' + card + ' 后合并已批准的提交',run('merge'));
    if (['ready','changes'].includes(t.state) && s.reviewers(t).includes(me)) {
      action('review',t,'对照 ' + card + ' 审查 git -C main diff ' + b.team.main_branch + '...collab/' + t.id,run('review',' --verdict "<approve或changes>" --notes "<审查意见>"'));
    }
    if (me === t.owner && t.state === 'changes') {
      const names = t.reviews.filter(r => r.head === t.current && r.verdict === 'changes').map(r => 'board/tasks/' + t.id + '/review-' + r.reviewer + '.json');
      action('fix',t,'阅读 ' + people(names) + '，在 ' + folder + ' 修正并提交', 'git -C ' + folder + ' status');
    }
    if (me === t.owner && (t.state === 'working' || t.state === 'blocked' && s.reply(t))) action('continue',t,'查看 ' + card + ' 和同目录 notes/，在 ' + folder + ' 继续任务','git -C ' + folder + ' status');
    if (t.state === 'open' && !s.deps(t).length) {
      if (b.team.mode === 'lead' && [b.team.lead,'human'].includes(me)) action('assign',t,'阅读 ' + card + ' 后指派给成员',run('claim',' --for "<成员>"'));
      if (b.team.mode === 'peer' && s.available.includes(me)) action('claim',t,'阅读 ' + card + ' 后领取任务',run('claim'));
    }
  }
  for (const t of s.topics.filter(t => !t.decision)) {
    const file = 'board/topics/' + t.id + '/topic.json';
    if (s.deciding(t) === me) action('decide',t,'阅读 ' + file + ' 和已结束轮次的发言，写下结论', command + 'decide ' + t.id + ' --me ' + me + ' --summary "<结论>"');
    if (t.missing.includes(me)) action('say',t,'阅读 ' + file + '，参加第 ' + t.round + ' 轮' + (t.round === 1 ? '，独立提出方案或弃权' : '，先读已结束轮次的方案'),command + 'say ' + t.id + ' --me ' + me + ' --stance propose "<方案>"');
  }
  const order = ['answer','merge','review','fix','decide','say','continue','claim','assign'];
  actions.sort((a,b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return {me,actions};
}
/** @param {ReturnType<typeof next>} data */
export const nextText = data => data.actions.map(a => a.text + '\n  ' + a.command).join('\n') || '暂无';
