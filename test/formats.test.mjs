// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { guardSchema, issues, validate } from '../collab/lib/schema.mjs';
import { matches, overlaps } from '../collab/lib/glob.mjs';
import { frontmatter } from '../collab/lib/files.mjs';
import { render } from '../collab/lib/init.mjs';

test('协议格式只使用已实现的关键字',() => {
  const dir = new URL('../collab/schemas/', import.meta.url);
  const files = fs.readdirSync(dir).filter(n => n.endsWith('.schema.json'));
  assert.ok(files.length >= 12);
  for (const file of files) guardSchema(JSON.parse(fs.readFileSync(new URL(file,dir),'utf8')),file);
  assert.throws(() => guardSchema({properties:{x:{unevaluatedItems:false}}},'future.json'),/future.json\/properties\/x\/unevaluatedItems.*实现/);
});
test('格式校验支持引用、组合、条件、结构相等和 Unicode 长度',() => {
  const ok = (s,v) => assert.deepEqual(validate(s,v),[]);
  const bad = (s,v) => assert.ok(validate(s,v).length);
  ok({$ref:'#/$defs/memberId'},'worker-1');
  bad({$ref:'common.schema.json#/$defs/memberId'},'human');
  ok({type:['string','null'],maxLength:1},'🐢');
  bad({type:'integer',minimum:0,maximum:1},0.5);
  bad({type:'integer',minimum:0,maximum:1},2);
  ok({const:{a:[1]}},{a:[1]});
  bad({uniqueItems:true},[{x:2,y:3},{y:3,x:2}]);
  bad({type:'array',minItems:1,items:{type:'string'}},[]);
  bad({type:'array',items:{type:'string'}},[7]);
  bad({oneOf:[{type:'integer'},{minimum:0}]},1);
  bad({anyOf:[{const:false},{const:null}]},'false');
  bad({allOf:[{minLength:1},{not:{enum:['no']}}]},'no');
  bad({type:'object',required:['x'],properties:{x:{type:'string'}},additionalProperties:false},{y:null});
  const conditional = {if:{properties:{a:{const:1}}},then:{required:['b']},else:{not:{required:['b']}}};
  ok(conditional,{a:1,b:2}); bad(conditional,{a:2,b:0});
  assert.ok(issues('message',{stance:'support'}).length);
  assert.ok(issues('message',{stance:'pass',on:'r01-aa'}).length);
  assert.deepEqual(issues('message',{stance:'object',on:'r01-aa'}),[]);
});
test('通配检查大小写、零层、多层、特殊文件名和范围交集',() => {
  for (const file of ['a.js','src/a.js','src/deep/a.js']) assert.ok(matches('**/?.js',file));
  assert.ok(matches('src/**/x?.txt','src/x猫.txt'));
  assert.ok(matches('**','src/sub/\na'));
  assert.ok(matches('[x].+','[x].+'));
  assert.ok(!matches('src/*','src/deep/a'));
  assert.ok(!matches('A?.js','ab.js'));
  assert.ok(!matches('**/x','prefixx'));
  assert.ok(overlaps('src/**/a*.js','src/api/*b.js'));
  assert.ok(!overlaps('src/*.js','src/lib/*.js'));
  assert.ok(!overlaps('docs/**','source/**'));
});
test('文件头按行解析，保留正文，不接受重复、嵌套或带引号的值',() => {
  const doc = frontmatter('---\r\nkind:  info \r\n---\r\n正文\n---\n');
  assert.deepEqual({...doc.header},{kind:'info'});
  assert.equal(doc.body,'正文\n---\n');
  for (const text of ['正文','---\nkind: info','---\nkind: x\nkind: y\n---','---\nkind:\n  nested: x\n---','---\nkind: "info"\n---','---\nkind: |\n---']) assert.throws(() => frontmatter(text));
});
test('模板处理行内及独占行的嵌套条件',() => {
  const team = {mode:'lead',lead:'aa',members:['aa','bb'],check_command:null};
  assert.equal(render('{{#lead}}\n主控 {{lead}}{{#check}}检查{{/check}}\n{{/lead}}\n{{#peer}}\n成员\n{{/peer}}\n',team),'主控 aa\n');
});
