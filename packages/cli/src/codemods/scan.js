// @ts-check
/** The two helpers the JavaScript codemods share: where the arguments of a call are, and which line an index is on. */

/** @param {string} source @param {number} index 1-based line */
export const lineOf = (source, index) => source.slice(0, index).split('\n').length;

/**
 * Skip a string, template literal or comment that starts at `i`; returns the index after it, or `i` when none starts there.
 * @param {string} s @param {number} i
 */
function skipLiteral(s, i) {
  const c = s[i];
  if (c === '/' && s[i + 1] === '/') { const e = s.indexOf('\n', i); return e < 0 ? s.length : e; }
  if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); return e < 0 ? s.length : e + 2; }
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < s.length; j++) { if (s[j] === '\\') j++; else if (s[j] === c || s[j] === '\n') return j + 1; }
    return s.length;
  }
  if (c === '`') {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === '`') return j + 1;
      else if (s[j] === '$' && s[j + 1] === '{') j = skipBraces(s, j + 1) - 1;
    }
    return s.length;
  }
  return i;
}

/** The index after the `}` that closes the `{` at `i`. @param {string} s @param {number} i */
function skipBraces(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const k = skipLiteral(s, j);
    if (k !== j) { j = k - 1; continue; }
    if (s[j] === '{') depth++;
    else if (s[j] === '}' && --depth === 0) return j + 1;
  }
  return s.length;
}

/**
 * The calls of a function in JavaScript or TypeScript source, with the range of each argument (text splices can then be made on them).
 * Strings, template literals and comments are skipped, so a mention in a comment is not a call. A method (`x.name(`) is not a call.
 * @param {string} source @param {string} name
 * @returns {{ start: number, args: { start: number, end: number, text: string }[], end: number }[]} `start`: the name, `end`: after `)`
 */
export function findCalls(source, name) {
  /** @type {ReturnType<typeof findCalls>} */ const calls = [];
  for (let i = 0; i < source.length; i++) {
    const k = skipLiteral(source, i);
    if (k !== i) { i = k - 1; continue; }
    if (!source.startsWith(name, i) || /[\w$.]/.test(source[i - 1] ?? '') || /[\w$]/.test(source[i + name.length] ?? '')) continue;
    let p = i + name.length;
    while (/\s/.test(source[p] ?? '')) p++;
    if (source[p] !== '(') continue;
    /** @type {{ start: number, end: number, text: string }[]} */ const args = [];
    let depth = 0, from = p + 1, j = p;
    for (; j < source.length; j++) {
      const s = skipLiteral(source, j);
      if (s !== j) { j = s - 1; continue; }
      const c = source[j];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') {
        if (--depth === 0) break;
      } else if (c === ',' && depth === 1) { args.push({ start: from, end: j, text: '' }); from = j + 1; }
    }
    if (j >= source.length) continue;
    args.push({ start: from, end: j, text: '' });
    for (const a of args) { // trim the whitespace around an argument, keep its range exact
      while (a.start < a.end && /\s/.test(source[a.start])) a.start++;
      while (a.end > a.start && /\s/.test(source[a.end - 1])) a.end--;
      a.text = source.slice(a.start, a.end);
    }
    if (args.length === 1 && !args[0].text) args.pop();
    calls.push({ start: i, args, end: j + 1 });
    i = p;
  }
  return calls;
}

/**
 * Apply text splices (non-overlapping, any order).
 * @param {string} source @param {{ start: number, end: number, text: string }[]} edits
 */
export function splice(source, edits) {
  let out = '', at = 0;
  for (const e of [...edits].sort((a, b) => a.start - b.start)) { out += source.slice(at, e.start) + e.text; at = e.end; }
  return out + source.slice(at);
}
