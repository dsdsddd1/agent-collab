// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { command, exclusive, input, now, read, refuse, save } from './files.mjs';
import { branch, dirty, git, invoke } from './git.mjs';
import { csv } from './options.mjs';

export const source = fileURLToPath(new URL('../', import.meta.url));
const modeName = mode => mode === 'lead' ? '主控模式（lead）' : '讨论模式（peer）';

/** 逐项复制以保留 Unicode 路径和入口权限。目标目录已经建好。
 * @param {string} from @param {string} to */
function copyTools(from,to) {
  for (const item of fs.readdirSync(from,{withFileTypes:true})) {
    const src = path.join(from,item.name), dest = path.join(to,item.name);
    if (item.isDirectory()) {
      fs.mkdirSync(dest);
      copyTools(src,dest);
    }
    else if (item.isFile()) {
      fs.copyFileSync(src,dest,fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dest,fs.statSync(src).mode & 0o777);
    } else refuse('工具包含非普通文件，请核对 ' + src);
  }
}

/** @param {string} template @param {any} team */
export function render(template, team) {
  const conditions = {lead:team.mode === 'lead', peer:team.mode === 'peer', check:!!team.check_command, manager:!!team.manager};
  const values = {...team, mode_name:modeName(team.mode), members:team.members.join(', '), manager:team.manager ?? ''};
  /** @type {string[]} */
  const blocks = [];
  const output = [];
  for (const line of template.replace(/\r\n/g, '\n').split('\n')) {
    let result = '', from = 0;
    const active = () => blocks.every(key => conditions[key]);
    for (const m of line.matchAll(/{{([#/]?)(\w+)}}/g)) {
      const [token, op, key] = m;
      if (active()) result += line.slice(from, m.index);
      if (op === '#') {
        if (!Object.hasOwn(conditions,key)) throw Error('模板条件无效 ' + key);
        blocks.push(key);
      } else if (op === '/') {
        if (blocks.pop() !== key) throw Error('模板条件不匹配 ' + key);
      } else if (active()) {
        if (!Object.hasOwn(values,key)) throw Error('模板变量无效 ' + key);
        result += String(values[key]);
      }
      from = /** @type {number} */ (m.index) + token.length;
    }
    if (active()) result += line.slice(from);
    if (!/^\s*{{[#/]\w+}}\s*$/.test(line) && (result || active())) output.push(result);
  }
  const text = output.join('\n');
  if (blocks.length || text.includes('{{')) throw Error('模板含未展开标记，请检查模板和配置值');
  return text;
}
/** @param {string} root @param {any} team @param {string} member */
export function prompt(root, team, member) {
  if (member && member === team.manager) {
    const cli = 'node "' + path.join(root,'collab','cli.mjs').split(path.sep).join('/') + '" ';
    return ['你是这个协作团队的管理员，编号 ' + member + '。本队是' + modeName(team.mode) + '，成员 ' + team.members.join('、') + '。',
      '团队文件夹：' + root,
      '你的工作区是团队文件夹的上一级目录（' + path.dirname(root) + '）。先完整读一遍团队文件夹里的 AGENTS.md，重点是「管理员」一节。',
      '你负责照看团队：查状态和检查结果、清理残留、把发给人的提问和交给人拍板的讨论转告我。不写代码、不领任务、不审查、不合并，也不改任何人的文件。',
      '所有协作命令写成 ' + cli + '<命令> --me ' + member + '。先运行 ' + cli + 'next --me ' + member + '，照它列出的事做；没有新的事时运行 ' + cli + 'wait --me ' + member + ' --timeout 240。',
      ...(team.mode === 'peer' ? ['这次的目标：（在这里写你要团队做的事）。先用 topic open 把它开成第一个讨论。'] : [])].join('\n');
  }
  if (!team.members.includes(member)) refuse('未知成员，请运行 ' + command + 'prompt 查看完整名单');
  const role = team.mode === 'peer' ? '讨论成员，参与议题、领取任务并审查其他成员的交付' :
    member === team.lead ? '主控，负责拆任务、指派、审查和合并' : '执行成员，完成主控指派的任务';
  return ['你是团队成员，你的编号是 ' + member + '。本队是' + modeName(team.mode) + '，你的角色是' + role + '。',
    '团队文件夹：' + root,
    '把这个团队文件夹当作工作区，先完整读一遍根目录的 AGENTS.md，按它第一节核对无误后再开工。',
    '然后在团队文件夹根目录运行 ' + command + 'next --me ' + member + '，照它列出的第一件事做；每做完一步再运行一次。',
    '没事可做时运行 ' + command + 'wait --me ' + member + ' --timeout 240。',
    ...(member === team.lead ? ['这次的目标：（在这里写你要团队做的事）'] : [])].join('\n');
}
/** @param {import('./options.mjs').Options} o */
export function init(o) {
  if (!o.args[0]) refuse('请用 ' + command + 'init <目录> 指定团队文件夹');
  const root = path.resolve(o.args[0]);
  const mode = o.need('mode'), members = csv(o.need('members')), lead = o.get('lead'), manager = o.get('manager');
  if (mode === 'lead' && !lead) refuse('主控模式需要 --lead <编号>，请重新运行 init');
  if (mode === 'peer' && o.has('lead')) refuse('讨论模式没有主控，请去掉 --lead 后重新运行 init');
  if (lead && !members.includes(lead)) members.unshift(lead);
  if (manager && (members.includes(manager) || manager === lead)) refuse('管理员不能同时是成员或主控，请给管理员另起一个编号');
  const team = {protocol:'agent-collab/1', mode, members, ...(lead ? {lead} : {}), ...(manager ? {manager} : {}),
    main_branch:o.get('branch','main'), check_command:o.get('check') || null,
    peer_reviews:o.integer('peer-reviews', mode === 'lead' ? 0 : 1), created_at:now()};
  /** @param {string} name */
  const reserved = name => { if (/^collab(\/|$)/i.test(name)) refuse('主分支不能叫 collab 或以 collab/ 开头（不分大小写；任务分支用这个前缀），请用 --branch 换一个分支，或先在源仓库里改名'); };
  reserved(team.main_branch);
  input('team',team);
  if (mode === 'lead' && team.peer_reviews !== 0) refuse('主控模式的 --peer-reviews 必须为 0，请重新运行 init');
  git(process.cwd(), 'check-ref-format', '--branch', team.main_branch);
  const existing = fs.lstatSync(root, {throwIfNoEntry:false});
  if (existing && (!existing.isDirectory() || fs.readdirSync(root).length)) refuse('目标目录必须不存在或为空，请用 ' + command + 'init <空目录> 重试');
  const rel = path.relative(source, root);
  if (rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))) refuse('团队不能建在工具目录内，请换目录执行 init');
  fs.mkdirSync(root, {recursive:true});
  // 先排他建出 board/ 占住这个目录：两个人同时对同一个空目录 init，只有一个能往下走。
  // 出错时只删这次自己建出来的东西，绝不碰别人的。
  try { fs.mkdirSync(path.join(root,'board')); }
  catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'EEXIST') refuse('有人正在这个目录建团队（或刚建好），请换一个空目录');
    throw error;
  }
  /** @type {string[]} */
  const created = ['board'];
  // 顶层条目一律排他新建，建成了才记为这次建的；出错时只删记下的，绝不碰别人放进来的东西。
  /** @param {string} name */
  const makeDir = name => {
    const dir = path.join(root,name);
    fs.mkdirSync(dir);
    created.push(name);
    return dir;
  };
  /** @param {string} name @param {string} text */
  const makeFile = (name,text) => {
    exclusive(path.join(root,name),text);
    created.push(name);
  };
  try {
    // 先确认这块磁盘支持硬链接：只建不改的协作文件都靠它排他新建。
    const probe = path.join(root,'board','.link-test.tmp');
    exclusive(probe,'');
    fs.rmSync(probe);
    const main = makeDir('main');
    const repo = o.get('repo');
    if (repo) {
      const local = fs.existsSync(repo) ? path.resolve(repo) : null;
      if (local && fs.statSync(local).isDirectory() && invoke(local,['rev-parse','--is-inside-work-tree']).stdout.trim() === 'true' && dirty(local).length) console.error('提醒：源仓库有未提交改动，这些改动不会带进团队。');
      git(root,'clone','--no-hardlinks',...(process.platform === 'win32' ? ['-c','core.longpaths=true'] : []),
        ...(o.has('branch') ? ['--branch',team.main_branch] : []),'--',local ?? repo,main);
      team.main_branch = branch(main);
      reserved(team.main_branch);
      input('team',team);
    } else git(root,'init','-b',team.main_branch,'--',main);
    git(main,'config','extensions.worktreeConfig','true');
    if (process.platform === 'win32') git(main,'config','core.longpaths','true');
    if (invoke(main,['rev-parse','--verify','HEAD']).status !== 0) {
      const actor = lead || 'human';
      git(main,'-c','user.name=' + actor,'-c','user.email=' + actor + '@agents.invalid','commit','--allow-empty','-m','初始化协作仓库');
    }
    makeDir('work');
    for (const dir of ['board/tasks','board/topics','board/locks',...members.concat('human',manager ? [manager] : []).map(m => 'board/drafts/' + m)]) fs.mkdirSync(path.join(root,dir),{recursive:true});
    copyTools(source,makeDir('collab'));
    makeFile('AGENTS.md',render(read(path.join(source,'templates/AGENTS.md')),team));
    for (const name of ['CLAUDE.md','GEMINI.md']) makeFile(name,'@AGENTS.md\n');
    // team.json 最后写：有了它命令才认这是个团队，不会看到建了一半的团队。
    save(path.join(root,'board/team.json'),'team',team);
  } catch (error) {
    // 建到一半失败：清掉这次建的东西，目录回到建之前的空样子。
    for (const name of created) fs.rmSync(path.join(root,name),{recursive:true,force:true,maxRetries:5,retryDelay:200});
    throw error;
  }
  console.log('团队文件夹已建好：' + root + '\n');
  console.log('下面是每个成员的开工提示。打开各家 Agent，工作区选团队文件夹本身，关掉工具自带的工作树功能，再把对应的提示粘贴进去。找不到了就在团队文件夹里运行 ' + command + 'prompt 再看。\n');
  console.log(members.map(m => '===== ' + m + ' =====\n' + prompt(root,team,m)).join('\n\n'));
  if (manager) console.log('\n===== ' + manager + '（管理员，工作区选团队文件夹的上一级目录）=====\n' + prompt(root,team,manager));
  else if (mode === 'peer') console.log('\n讨论模式可以先把目标开成第一个讨论（在团队文件夹里运行）：\n' + command + 'topic open --me human --title "<目标>" --question "<目标、约束和已知条件>"');
}
