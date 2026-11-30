// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { issues } from './schema.mjs';

export const command = 'node collab/cli.mjs ';
export class Refusal extends Error {}
/** @param {string} message @returns {never} */
export function refuse(message) { throw new Refusal(message); }
/** @param {unknown} error */
export const describe = error => error instanceof Error ? error.message : String(error);
/** @param {unknown} error @param {string} code */
export const hasCode = (error, code) => /** @type {NodeJS.ErrnoException} */ (error)?.code === code;
export const now = () => new Date().toISOString();
/** @param {string} file */
export const entries = file => fs.readdirSync(file, {withFileTypes: true}).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
/** @param {string} file */
export const read = file => fs.readFileSync(file, 'utf8');
/** @param {unknown} value */
export const jsonText = value => JSON.stringify(value, null, 2) + '\n';
/** @param {string} root @param {...string} parts */
export function location(root, ...parts) {
  const file = path.resolve(root, ...parts);
  const rel = path.relative(root, file);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) refuse('路径超出团队目录，请检查路径');
  let dir = root;
  for (const part of rel.split(path.sep)) {
    dir = path.join(dir, part);
    if (fs.lstatSync(dir, {throwIfNoEntry: false})?.isSymbolicLink()) refuse('协作路径是符号链接，请检查 ' + dir);
  }
  return file;
}
/** @param {string} kind @param {any} data */
export function input(kind, data) {
  const problems = issues(kind, data);
  if (problems.length) refuse('参数不符合 ' + kind + ' 格式，' + problems.join('；') + '。请修正后重试');
}
/** @param {string} file @param {string} kind */
export function record(file, kind) {
  const data = JSON.parse(read(file));
  const problems = issues(kind, data);
  if (problems.length) refuse(file + ' 格式错误，' + problems.join('；') + '。请运行 ' + command + 'check');
  return data;
}
/** @param {string} file @param {string} kind */
export const optional = (file, kind) => fs.existsSync(file) ? record(file, kind) : null;

/** 将新任务或议题连同必需文件一次发布，读取者不会看到半张卡。
 * @param {string} root @param {string} dest @param {(dir:string)=>void} build */
export function publish(root,dest,build) {
  const dir = fs.mkdtempSync(location(root,'.agent-collab','new-'));
  try {
    build(dir);
    if (fs.existsSync(dest)) refuse('编号已被占用，请运行 ' + command + 'status 并重试');
    fs.renameSync(dir,dest);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}

/** @param {string} file @param {string} text */
export function exclusive(file, text) {
  let fd;
  try { fd = fs.openSync(file, 'wx'); }
  catch (error) {
    if (hasCode(error, 'EEXIST')) refuse(file + ' 已存在，请运行 ' + command + 'status 后重试');
    throw error;
  }
  try {
    try { fs.writeFileSync(fd, text, 'utf8'); }
    finally { fs.closeSync(fd); }
  } catch (error) { fs.unlinkSync(file); throw error; }
}
/** @param {string} file @param {string} kind @param {any} data @param {boolean} [createOnly] */
export function save(file, kind, data, createOnly = false) {
  const problems = issues(kind, data);
  if (problems.length) throw Error('程序生成的 ' + file + ' 不合格式，' + problems.join('；'));
  if (createOnly) return exclusive(file, jsonText(data));
  const temp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomUUID() + '.tmp');
  exclusive(temp, jsonText(data));
  try { fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, {force: true}); }
}
/** @param {string} text */
export function frontmatter(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const end = lines.indexOf('---', 1);
  if (lines[0] !== '---' || end < 1) throw Error('文件头需要两行 ---');
  /** @type {Record<string,string>} */
  const header = Object.create(null);
  for (const line of lines.slice(1, end)) {
    const row = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/.exec(line);
    if (!row || Object.hasOwn(header, row[1])) throw Error('文件头字段重复或格式错误：' + line);
    const value = row[2].trim();
    if (/^["']/.test(value) || /^[|>]$/.test(value)) throw Error('文件头只接受单行无引号的值');
    header[row[1]] = value;
  }
  return {header, body: lines.slice(end + 1).join('\n')};
}
/** @param {string} file @param {string} kind @param {Record<string,string>} header @param {string} body */
export function markdown(file, kind, header, body) {
  const problems = issues(kind, header);
  if (problems.length) throw Error('程序生成的文件头不合格式，' + problems.join('；'));
  const lines = Object.entries(header).map(([key, value]) => key + ': ' + value);
  exclusive(file, ['---', ...lines, '---', body.replace(/\r\n?/g, '\n').trimEnd(), ''].join('\n'));
}
/** @param {number} pid */
export function alive(pid) {
  if (pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return !hasCode(error, 'ESRCH'); }
}
/** 多文件变更用带 PID 的取号队列串行化。每个进程只改自己的票，崩溃后旧票自动失效。
 * @template T @param {string} root @param {string} scope @param {()=>T} run @returns {T} */
export function transaction(root, scope, run) {
  const dir = location(root, '.agent-collab', scope);
  fs.mkdirSync(dir, {recursive: true});
  const id = process.pid + '-' + randomUUID();
  const name = n => path.join(dir, n + '_' + id);
  let file = name(0);
  exclusive(file, '');
  const tickets = () => fs.readdirSync(dir).flatMap(item => {
    const m = /^(\d+)_(\d+)-([a-f0-9-]{36})$/.exec(item);
    return m && item !== path.basename(file) && alive(Number(m[2])) ? [{n: Number(m[1]), id: item.slice(item.indexOf('_')+1)}] : [];
  });
  try {
    const number = tickets().reduce((max, t) => Math.max(max, t.n), 0) + 1;
    fs.renameSync(file, name(number));
    file = name(number);
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    const start = Date.now();
    while (tickets().some(t => t.n < number || (t.n === number && t.id < id))) {
      if (Date.now() - start > 10000) refuse('其他命令正在写协作板，请稍后运行 ' + command + 'status 并重试');
      Atomics.wait(sleeper, 0, 0, 25);
    }
    return run();
  } finally { fs.unlinkSync(file); }
}
