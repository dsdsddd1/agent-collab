// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { command, read, refuse } from './files.mjs';

export const usage = {
  init: '<目录> --mode lead|peer --members <成员列表> [--lead <主控>] [--manager <管理员>] [--repo <仓库>] [--branch <主分支>] [--check <命令>] [--peer-reviews <批准数>]',
  prompt: '[编号]', status: '[--json]', next: '--me <编号> [--json]', wait: '--me <编号> [--timeout <秒>]', check: '[--json]',
  'task add': '--me <编号> --title <标题> --goal <目标> --paths <范围> --accept <验收标准> [--after <前置任务>] [--source <议题>]',
  'task edit': '<任务> --me <编号> [--title <标题>] [--goal <目标>] [--paths <范围>] [--accept <验收标准>] [--after <前置任务>]',
  'task cancel': '<任务> --me <编号>', claim: '<任务> --me <编号> [--for <领取人>]',
  progress: '<任务> --me <编号> --state working|blocked|ready [--summary <摘要>]',
  note: '<任务> --me <编号> --kind question|answer|info [--to <编号>] [--re <提问文件名>] <正文或 --file 文件>',
  review: '<任务> --me <编号> --verdict approve|changes [--notes <意见> 或 --file <文件>]', merge: '<任务> --me <编号>',
  'topic open': '--me <编号> --title <标题> --question <问题> [--participants <成员>] [--rounds <轮数>] [--decider <拍板人或规则>] [--context <材料>]',
  say: '<议题> --me <编号> --stance propose|support|object|pass [--on <方案>] [正文或 --file 文件]',
  decide: '<议题> --me <编号> [--proposal <方案>] [--summary <结论>]', unlock: '--me <人或管理员> [--pid <进程号>]', help: '',
};
export const help = () => '团队协作命令（可用 --team <目录> 指定团队）\n' + Object.entries(usage).map(([k,v]) => command + k + ' ' + v).join('\n');
/** @param {string} s */
export const csv = s => s === '' ? [] : s.split(',').map(v => v.trim());

export class Options {
  /** @param {string[]} argv */
  constructor(argv) {
    /** @type {Map<string,string[]>} */
    this.options = new Map();
    /** @type {string[]} */
    this.args = [];
    for (let i = 0; i < argv.length; i++) {
      const word = argv[i];
      if (!word.startsWith('--')) { this.args.push(word); continue; }
      const key = word.slice(2);
      if (this.options.has(key) && !['accept','context'].includes(key)) refuse('参数重复 ' + word + '，请运行 ' + command + 'help');
      const value = key === 'json' || key === 'help' ? '1' : argv[++i];
      if (value === undefined || value.startsWith('--')) refuse(word + ' 缺少值，请运行 ' + command + 'help');
      this.options.set(key, [...this.all(key), value]);
    }
    let action = this.args.shift() ?? 'help';
    if (action === 'topic' || action === 'task') action += ' ' + this.args.shift();
    if (this.has('help')) action = 'help';
    if (!Object.hasOwn(usage, action)) refuse('未知命令，请运行 ' + command + 'help');
    this.action = action;
    const spec = usage[action];
    for (const key of this.options.keys()) {
      if (!['team','help'].includes(key) && !(spec.match(/--[\w-]+/g) ?? []).includes('--' + key)) refuse('此命令不接受 --' + key + '，请查看 ' + command + 'help');
    }
    const max = ['say','note'].includes(action) ? Infinity : /^(?:<目录>|<任务>|<议题>|\[编号\])/.test(spec) ? 1 : 0;
    if (this.args.length > max) refuse('位置参数过多，请查看 ' + command + 'help');
  }
  /** @param {string} k */ all(k) { return this.options.get(k) ?? []; }
  /** @param {string} k */ has(k) { return this.options.has(k); }
  /** @param {string} k @param {string} [fallback] */ get(k, fallback = '') { return this.all(k)[0] ?? fallback; }
  /** @param {string} k */ need(k) { return this.get(k).trim() ? this.get(k) : refuse('缺少 --' + k + '，请查看 ' + command + 'help'); }
  id() { return this.args[0] || refuse('缺少任务或议题编号，请运行 ' + command + 'status'); }
  /** @param {string} k @param {number} fallback */ integer(k, fallback) {
    if (!this.has(k)) return fallback;
    const v = this.get(k);
    if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v))) refuse('--' + k + ' 需要非负整数，请修正后重试');
    return Number(v);
  }
  /** @param {import('./board.mjs').Board} b @param {string} me */
  body(b, me) {
    const inline = this.action === 'review' ? this.get('notes') : this.args.slice(1).join(' ');
    if (!this.has('file')) return {text: inline, done() {}};
    if (inline || this.has('notes')) refuse('正文和 --file 只能选一个，请查看 ' + command + 'help');
    const file = path.resolve(this.need('file'));
    const stat = fs.statSync(file, {bigint:true});
    if (!stat.isFile()) refuse('--file 需要普通文件，请修正路径后重试');
    // 用完就删的只有自己草稿区里的普通文件。草稿区和文件所在的目录都解析成真实路径再比：团队文件夹可能经过
    // 符号链接、目录联接或短文件名。文件本身不解析：它要是一个链接，删掉的会是链接本身（可能在草稿区外），所以链接一律不删。
    /** @param {string} p */
    const real = p => { try { return fs.realpathSync.native(p); } catch { try { return fs.realpathSync(p); } catch { return p; } } };
    const draft = real(b.path('board/drafts', me));
    const where = () => path.join(real(path.dirname(file)), path.basename(file));
    const plain = () => !!fs.lstatSync(file, {throwIfNoEntry:false})?.isFile();
    const rel = path.relative(draft, where());
    const inside = rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel) && plain();
    const text = read(file);
    return {text, done() {
      if (!inside || where() !== path.join(draft, rel) || !plain()) return;
      const current = fs.statSync(file, {bigint:true});
      if (current.dev === stat.dev && current.ino === stat.ino && current.ctimeNs === stat.ctimeNs && read(file) === text) fs.unlinkSync(file);
    }};
  }
}
