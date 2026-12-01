// @ts-check
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { command, refuse } from './files.mjs';
import { matches } from './glob.mjs';

/** @param {string} cwd @param {string[]} args @param {Record<string,string>} [extra] */
export function invoke(cwd, args, extra = {}) {
  const env = {...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0'};
  for (const key of ['GIT_DIR','GIT_COMMON_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_NAMESPACE',
    'GIT_AUTHOR_NAME','GIT_AUTHOR_EMAIL','GIT_COMMITTER_NAME','GIT_COMMITTER_EMAIL']) delete env[key];
  Object.assign(env, extra);
  const result = spawnSync('git', args, {cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true});
  if (result.error) throw Error('无法运行 git，' + result.error.message);
  return result;
}
/** @param {string} cwd @param {...string} args */
export function git(cwd, ...args) {
  const r = invoke(cwd, args);
  if (r.status !== 0) refuse('Git 操作失败，' + (r.stderr || r.stdout).trim() + '。请运行 ' + command + 'check 后重试');
  return r.stdout;
}
/** @param {string} cwd @param {string} [ref] */
export const head = (cwd, ref = 'HEAD') => git(cwd, 'rev-parse', '--verify', ref + '^{commit}').trim();
/** @param {string} cwd */
export const branch = cwd => git(cwd, 'branch', '--show-current').trim();
/** 某人在提交里的名字和邮箱：成员用编号；人用仓库里设好的身份，没有就用 human。
 * @param {string} cwd @param {string} actor */
export function person(cwd, actor) {
  const setting = key => actor === 'human' && invoke(cwd, ['config', '--get', key]).stdout.trim();
  return {name: setting('user.name') || actor, email: setting('user.email') || actor + '@agents.invalid'};
}
/** @param {string} cwd @param {string} actor */
export function identity(cwd, actor) {
  const p = person(cwd, actor);
  return ['-c', 'user.name=' + p.name, '-c', 'user.email=' + p.email];
}
/** @param {string} output */
const nul = output => output.split('\0').slice(0, -1);
/** @param {string} cwd */
export function dirty(cwd) {
  const rows = nul(git(cwd, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'));
  /** @type {string[]} */
  const names = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    names.push(row.slice(3));
    if (/[RC]/.test(row.slice(0, 2))) names.push(rows[++i]);
  }
  return names;
}
/** @param {string} cwd @param {string} main @param {string[]} patterns */
export function outside(cwd, main, patterns) {
  const committed = nul(git(cwd, 'diff', '--name-only', '--no-renames', '-z', 'refs/heads/' + main + '...HEAD', '--'));
  return [...new Set([...committed, ...dirty(cwd)])].filter(name => !patterns.some(p => matches(p, name)));
}
/** 解析成真实路径：符号链接、Windows 的目录联接、8.3 短文件名和 subst 盘都换成 git 报出来的那种写法。
 * 系统自带的解析在个别虚拟盘上会失败，那就退回 Node 自己的解析。 @param {string} p */
function real(p) {
  try { return fs.realpathSync.native(p); }
  catch { return fs.realpathSync(p); }
}
/** 比较路径用的键。git 报出来的路径是解析过的真实路径，自己拼的路径可能经过符号链接（macOS 的 /var、/tmp）
 * 或短文件名（Windows 的 RUNNER~1），所以两边都先解析；路径还不存在时，解析存在的最长前缀再接上后面。
 * 统一用 / 分隔，Windows 上不分大小写。 @param {string} value */
export function pathKey(value) {
  let base = path.resolve(value);
  /** @type {string[]} */
  const rest = [];
  let found = base;
  while (true) {
    try { found = real(base); break; }
    catch {
      const parent = path.dirname(base);
      if (parent === base) { found = base; break; }
      rest.unshift(path.basename(base));
      base = parent;
    }
  }
  const p = path.join(found,...rest).split(path.sep).join('/');
  return process.platform === 'win32' ? p.toLowerCase() : p;
}
/** 主工作区必须自己持有仓库，避免 Git 向上发现另一个仓库。
 * @param {string} main */
export function verifyMain(main) {
  const dir = path.resolve(main,'.git');
  if (!fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory() ||
      pathKey(git(main,'rev-parse','--path-format=absolute','--git-common-dir').trim()) !== pathKey(dir)) {
    refuse('main/ 缺少独立的 Git 仓库，请由人核对 main/.git 并运行 ' + command + 'check');
  }
}
/** @param {string} main */
export function worktrees(main) {
  /** @type {Map<string,string>} */
  const result = new Map();
  for (const row of git(main, 'worktree', 'list', '--porcelain', '-z').split('\0\0')) {
    const fields = row.split('\0');
    if (fields[0].startsWith('worktree ')) result.set(pathKey(fields[0].slice(9)), fields.find(x => x.startsWith('branch '))?.slice(7) ?? '');
  }
  return result;
}
/** 不跑项目自带 git 钩子的参数：钩子目录指向一个不存在的地方。合并往 main/ 写东西时用。
 * @param {string} root 团队文件夹 */
export const noHooks = root => ['-c', 'core.hooksPath=' + path.join(root, 'board', 'locks', '.no-hooks')];
/** 主分支上这个任务的合并提交（上次合并在快进之后、写记录之前被打断时会有）。
 * 只找领取之后（base 之后）的提交，以前别的团队在这个仓库里留下的同号提交不算。
 * 尾注按协议的写法认（冒号分隔），不受用户 trailer.* 设置影响。
 * @param {string} main @param {string} mainBranch @param {string} id @param {string} base
 * @returns {{commit:string,head:string,by:string}|null} */
export function published(main, mainBranch, id, base) {
  const field = key => '%(trailers:key=' + key + ',valueonly,separator=)%x00';
  const out = git(main, '-c', 'trailer.separators=:', 'log', '-F', '--grep=Collab-Task: ' + id,
    '--format=%H%x00' + field('Collab-Task') + field('Collab-Head') + field('Collab-Merged-By'),
    base + '..refs/heads/' + mainBranch, '--');
  for (const row of out.split('\n')) {
    const [commit, task, head, by] = row.split('\0').map(x => x.trim());
    if (commit && task === id && /^[0-9a-f]{40,64}$/.test(head)) return {commit, head, by};
  }
  return null;
}
/** @param {string} cwd @param {string|null} cmd */
export function runCheck(cwd, cmd) {
  if (!cmd) return;
  const result = spawnSync(cmd, {cwd, shell: true, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024});
  if (result.status !== 0 || result.error) {
    const tail = [result.stdout, result.stderr, result.error?.message].filter(Boolean).join('\n').trimEnd().split(/\r?\n/).slice(-40).join('\n');
    refuse('检查命令失败，请在任务工作树修正并重新交付。命令 ' + cmd + '\n' + tail);
  }
}
