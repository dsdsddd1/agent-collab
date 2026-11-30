#!/usr/bin/env node
// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { actionKey, listText, next, nextText, status, statusText } from './lib/agenda.mjs';
import { Board, taskId, topicId } from './lib/board.mjs';
import { check } from './lib/check.mjs';
import { command, describe, location, refuse, Refusal } from './lib/files.mjs';
import { init, prompt, source } from './lib/init.mjs';
import { verifyMain } from './lib/git.mjs';
import { hold, unlock } from './lib/locks.mjs';
import { merge } from './lib/merge.mjs';
import { help, Options } from './lib/options.mjs';
import { cancel, claim, note, progress, review, taskCard } from './lib/tasks.mjs';
import { decide, openTopic, say } from './lib/topics.mjs';

/** @param {string[]} argv */
async function run(argv) {
  const o = new Options(argv);
  if (o.action === 'help') { console.log(help()); return 0; }
  if (o.action === 'init') { init(o); return 0; }
  const root = path.resolve(o.get('team',path.resolve(source,'..')));
  if (!fs.existsSync(location(root,'board/team.json'))) refuse('找不到 board/team.json，请用 --team <团队文件夹> 或运行 ' + command + 'init <目录> 建队');
  if (o.action === 'check') {
    const report = check(root);
    if (o.has('json')) {
      console.log(JSON.stringify(report));
      if (report.errors.length) console.error('拒绝：检查发现 ' + report.errors.length + ' 项错误，请按报告修正后运行 ' + command + 'check');
    }
    else {
      for (const f of report.errors) console.error('拒绝：' + f.where + ' ' + f.message);
      for (const f of report.warnings) console.log('提醒：' + f.where + ' ' + f.message);
      if (report.errors.length) console.error('请按报告核对相应文件，再运行 ' + command + 'check');
      else console.log('检查通过');
    }
    return report.errors.length ? 1 : 0;
  }
  const b = new Board(root);
  if (o.action === 'prompt') {
    const everyone = [...b.team.members,...(b.manager ? [b.manager] : [])];
    console.log((o.args.length ? o.args : everyone).map(m => prompt(b.root,b.team,m)).join('\n\n'));
    return 0;
  }
  if (o.action === 'status') {
    const data = status(b);
    console.log(o.has('json') ? JSON.stringify(data) : statusText(data));
    return 0;
  }
  const me = b.member(o.need('me'));
  if (o.action === 'next') {
    const data = next(b,me);
    console.log(o.has('json') ? JSON.stringify(data) : nextText(data));
    return 0;
  }
  if (o.action === 'wait') {
    // 只在出现开始等时还没有的待办时返回，已经知道的事不会反复把人叫醒。
    const end = Date.now() + o.integer('timeout',240) * 1000;
    const seen = new Set(next(b,me).actions.map(actionKey));
    while (true) {
      const data = next(b,me);
      const fresh = data.actions.filter(a => !seen.has(actionKey(a)));
      if (fresh.length) {
        console.log(o.has('json') ? JSON.stringify({...data,actions:fresh}) : '有新的待办：\n' + listText(fresh));
        return 0;
      }
      const left = end - Date.now();
      if (left <= 0) {
        console.log(o.has('json') ? JSON.stringify({...data,actions:[]}) : '没有新的待办' + (data.actions.length ? '。手上还有 ' + data.actions.length + ' 件没处理完：\n' + listText(data.actions) : '。'));
        return 2;
      }
      await sleep(Math.min(3000,left));
    }
  }
  verifyMain(b.main);
  const apply = () => {
    switch (o.action) {
      case 'task add': return taskCard(b,o,me);
      // 改任务卡、审查和合并互斥：拿着锁读状态、写记录，合并的最后一步不会被插进来。
      case 'task edit': return hold(b,me,o.id(),'edit',() => taskCard(b,o,me));
      case 'task cancel': return cancel(b,o.id(),me);
      case 'claim': return claim(b,o,me);
      case 'progress': return progress(b,o.id(),o,me);
      case 'note': return note(b,b.task(o.id()),o,me);
      case 'review': return hold(b,me,o.id(),'review',() => review(b,b.task(o.id()),o,me));
      case 'merge': return merge(b,o.id(),me);
      case 'topic open': return openTopic(b,o,me);
      case 'say': return say(b,o,me);
      case 'decide': return decide(b,o,me);
      case 'unlock': return unlock(b,me,o.has('pid') ? o.integer('pid',0) : null);
    }
  };
  if (!['unlock','topic open','task add'].includes(o.action)) {
    const topic = o.action === 'decide' || o.action === 'say';
    if (!(topic ? topicId : taskId).test(o.id())) refuse('编号无效，请运行 ' + command + 'status 查看编号');
  }
  apply();
  return 0;
}
try { process.exitCode = await run(process.argv.slice(2)); }
catch (error) {
  console.error((error instanceof Refusal ? '拒绝：' : '出错：') + describe(error));
  if (!(error instanceof Refusal)) console.error('这不是正常的拒绝，请运行 ' + command + 'check 核对团队状态，并把这段输出告诉人。');
  process.exitCode = 1;
}
