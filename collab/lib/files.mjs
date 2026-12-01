// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { issues } from './schema.mjs';

export const command = 'node collab/cli.mjs ';
export class Refusal extends Error {}
/** 排他新建时文件已存在。 */
export class Taken extends Refusal {}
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
  let data;
  try { data = JSON.parse(read(file)); }
  catch { refuse(file + ' 内容损坏，不是完整的 JSON，请运行 ' + command + 'check，并告诉人或管理员'); }
  const problems = issues(kind, data);
  if (problems.length) refuse(file + ' 格式错误，' + problems.join('；') + '。请运行 ' + command + 'check');
  return data;
}
/** @param {string} file @param {string} kind */
export const optional = (file, kind) => fs.existsSync(file) ? record(file, kind) : null;

/** 排他新建目录：已存在说明别人先用了这个编号，返回 false。
 * @param {string} dir */
export function claimDir(dir) {
  try { fs.mkdirSync(dir); return true; }
  catch (error) { if (hasCode(error, 'EEXIST')) return false; throw error; }
}

/** @param {string} file @param {string} text */
const writeTemp = (file, text) => {
  const temp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomUUID() + '.tmp');
  fs.writeFileSync(temp, text, {encoding: 'utf8', flag: 'wx'});
  return temp;
};
/** 删临时文件。删不掉（Windows 上被杀毒软件之类的程序占着）不算失败：正式文件已经写好或者根本没写，
 * 留下的临时文件 check 会报出来，稍后删掉就行。 @param {string} temp */
function dropTemp(temp) {
  try { fs.rmSync(temp, {force: true, maxRetries: 5, retryDelay: 100}); }
  catch (error) { console.error('提醒：临时文件 ' + temp + ' 没删掉（' + describe(error) + '），不影响结果，稍后手动删掉即可'); }
}
/** @param {string} file */
const taken = file => new Taken(file + ' 已存在，说明别人先写了，请运行 ' + command + 'status 后重试');
/** 排他新建：先把完整内容写进临时文件，再用硬链接一次放到位；目标已存在就失败。
 * 进程中途被杀也不会留下写了一半的文件。不支持硬链接的文件系统直接拒绝，不退回别的写法。
 * @param {string} file @param {string} text */
export function exclusive(file, text) {
  const temp = writeTemp(file, text);
  try { fs.linkSync(temp, file); }
  catch (error) {
    if (hasCode(error, 'EEXIST')) throw taken(file);
    refuse('无法在 ' + path.dirname(file) + ' 里排他新建文件（' + describe(error) + '）。团队文件夹要放在支持硬链接的本地磁盘上（NTFS、APFS、ext4 等），不支持 exFAT、FAT32 和部分网络盘');
  } finally { dropTemp(temp); }
}
/** @param {string} file @param {string} kind @param {any} data @param {boolean} [createOnly] */
export function save(file, kind, data, createOnly = false) {
  const problems = issues(kind, data);
  if (problems.length) throw Error('程序生成的 ' + file + ' 不合格式，' + problems.join('；'));
  if (createOnly) return exclusive(file, jsonText(data));
  const temp = writeTemp(file, jsonText(data));
  try { fs.renameSync(temp, file); }
  finally { dropTemp(temp); }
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
