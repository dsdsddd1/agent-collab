// @ts-check
import fs from 'node:fs';
import { isDeepStrictEqual as equal } from 'node:util';

/** @typedef {Record<string, any>} Schema */
const schemaDir = new URL('../schemas/', import.meta.url);
/** @type {Map<string, Schema>} */
const documents = new Map();
const annotations = ['$schema', '$id', 'title', 'description'];
const keywords = new Set([...annotations, '$ref', '$defs', 'type', 'enum', 'const', 'pattern',
  'minLength', 'maxLength', 'minimum', 'maximum', 'required', 'properties', 'additionalProperties',
  'items', 'minItems', 'uniqueItems', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else']);

/** @param {string} file */
function load(file) {
  if (!/^[a-z]+\.schema\.json$/.test(file)) throw Error('无效的格式文件名 ' + file);
  if (!documents.has(file)) documents.set(file, JSON.parse(fs.readFileSync(new URL(file, schemaDir), 'utf8')));
  return /** @type {Schema} */ (documents.get(file));
}

/** 检查格式定义本身，在引入新关键字时给维护者准确位置。
 * @param {Schema} schema @param {string} where */
export function guardSchema(schema, where) {
  for (const [key, value] of Object.entries(schema)) {
    const path = where + '/' + key;
    if (!keywords.has(key)) throw Error(path + ' 是未支持的关键字，请先实现校验并添加测试');
    if (['properties', '$defs'].includes(key)) {
      for (const [name, child] of Object.entries(value)) guardSchema(/** @type {Schema} */ (child), path + '/' + name);
    } else if (['allOf', 'anyOf', 'oneOf'].includes(key)) {
      value.forEach((child, i) => guardSchema(child, path + '/' + i));
    } else if (['items', 'if', 'then', 'else', 'not'].includes(key)) guardSchema(value, path);
    else if (key === 'additionalProperties' && value !== false) throw Error(path + ' 只支持 false，请扩展校验器');
  }
}

/** @param {Schema} schema @param {any} value @param {string} [file] @param {string} [path] @returns {string[]} */
export function validate(schema, value, file = 'common.schema.json', path = '$') {
  /** @type {string[]} */
  const errors = [];
  const fail = (message) => errors.push(path + ' ' + message);
  const child = (s) => validate(s, value, file, path);
  if (schema.$ref) {
    const ref = /^([a-z]+\.schema\.json)?#\/\$defs\/([\w-]+)$/.exec(schema.$ref);
    if (!ref) throw Error('不支持的格式引用 ' + schema.$ref);
    const target = ref[1] || file;
    const definition = load(target).$defs?.[ref[2]];
    if (!definition) throw Error('找不到格式定义 ' + schema.$ref);
    errors.push(...validate(definition, value, target, path));
  }
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (schema.type && ![schema.type].flat().some(t => t === type || (t === 'integer' && Number.isInteger(value)))) fail('类型应为 ' + schema.type);
  if ('const' in schema && !equal(schema.const, value)) fail('必须等于 ' + JSON.stringify(schema.const));
  if (schema.enum && !schema.enum.some(v => equal(v, value))) fail('必须取 ' + schema.enum.join('、') + ' 之一');
  if (type === 'string') {
    const size = [...value].length;
    if (size < schema.minLength || size > schema.maxLength) fail('文字长度超限');
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) fail('格式应符合 ' + schema.pattern);
  }
  if (type === 'number' && (value < schema.minimum || value > schema.maximum)) fail('数值超限');
  if (type === 'object') {
    for (const name of schema.required ?? []) if (!Object.hasOwn(value, name)) fail('缺少字段 ' + name);
    for (const name of Object.keys(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, name)) errors.push(...validate(schema.properties[name], value[name], file, path + '.' + name));
      else if (schema.additionalProperties === false) fail('多余字段 ' + name);
    }
  }
  if (type === 'array') {
    if (value.length < schema.minItems) fail('项目太少');
    value.forEach((item, i) => {
      if (schema.uniqueItems && value.slice(0, i).some(v => equal(v, item))) fail('第 ' + (i + 1) + ' 项重复');
      if (schema.items) errors.push(...validate(schema.items, item, file, path + '[' + i + ']'));
    });
  }
  for (const s of schema.allOf ?? []) errors.push(...child(s));
  if (schema.anyOf && !schema.anyOf.some(s => !child(s).length)) fail('不符合任何允许的格式');
  if (schema.oneOf && schema.oneOf.filter(s => !child(s).length).length !== 1) fail('必须符合恰好一种允许的格式');
  if (schema.not && !child(schema.not).length) fail('含有此处禁止的字段或值');
  if (schema.if) {
    const branch = child(schema.if).length ? schema.else : schema.then;
    if (branch) errors.push(...child(branch));
  }
  return errors;
}

/** @param {string} kind @param {any} data */
export function issues(kind, data) {
  const file = kind + '.schema.json';
  return validate(load(file), data, file);
}
