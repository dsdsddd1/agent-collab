// @ts-check
/** @typedef {{to:number, char?:string, kind:'literal'|'segment'|'any'|'empty'}} Edge */

/** 编译为有限状态机；两个路径范围有共同可接受的路径时才提示重叠。
 * @param {string} pattern @param {boolean} literal */
function machine(pattern, literal) {
  /** @type {Edge[][]} */
  const edges = [[]];
  let pos = 0;
  const chars = [...pattern];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    const next = edges.push([]) - 1;
    if (!literal && char === '*') {
      const double = chars[i + 1] === '*';
      if (double) i++;
      edges[pos].push({kind: 'empty', to: next});
      if (double && chars[i + 1] === '/') {
        i++;
        const loop = edges.push([]) - 1;
        edges[pos].push({kind: 'empty', to: loop});
        edges[loop].push({kind: 'any', to: loop}, {kind: 'literal', char: '/', to: next});
      } else edges[pos].push({kind: double ? 'any' : 'segment', to: pos});
    } else edges[pos].push({kind: !literal && char === '?' ? 'segment' : 'literal', char, to: next});
    pos = next;
  }
  return {edges, end: pos};
}
/** @param {Edge} a @param {Edge} b */
function compatible(a, b) {
  if (a.kind === 'literal' && b.kind === 'literal') return a.char === b.char;
  return !(a.kind === 'segment' && b.char === '/' || b.kind === 'segment' && a.char === '/');
}
/** @param {string} a @param {string} b @param {boolean} literal */
function intersects(a, b, literal) {
  const left = machine(a, false), right = machine(b, literal);
  const seen = new Set();
  const todo = [[0, 0]];
  while (todo.length) {
    const [i, j] = /** @type {number[]} */ (todo.pop());
    if (i === left.end && j === right.end) return true;
    const key = i + ':' + j;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const y of right.edges[j]) if (y.kind === 'empty') todo.push([i, y.to]);
    for (const x of left.edges[i]) {
      if (x.kind === 'empty') todo.push([x.to, j]);
      else for (const y of right.edges[j]) {
        if (y.kind !== 'empty' && compatible(x, y)) todo.push([x.to, y.to]);
      }
    }
  }
  return false;
}
/** @param {string} pattern @param {string} file */
export const matches = (pattern, file) => intersects(pattern, file, true);
/** @param {string} a @param {string} b */
export const overlaps = (a, b) => intersects(a, b, false);
