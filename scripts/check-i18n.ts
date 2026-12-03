/**
 * i18n check: every key used with t('…') or data-i18n="…" must be registered in BOTH pt and en,
 * and pt/en must register the same keys.
 *
 *   npm run i18n:check
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|html)$/.test(name) && !name.endsWith('.test.ts') && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

/** Index of the brace that closes the one at `open`, skipping strings and comments. */
function matchBrace(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      for (i++; i < src.length && src[i] !== q; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      i = src.indexOf('\n', i);
      if (i < 0) return -1;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i) + 1;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

/** Keys at the top level of an object literal body. */
function topLevelKeys(body: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  const re = /['"]([\w.:-]+)['"]\s*:|[{}[\]()]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const tok = m[0];
    if (tok === '{' || tok === '[' || tok === '(') depth++;
    else if (tok === '}' || tok === ']' || tok === ')') depth--;
    else if (depth === 0 && m[1]) keys.push(m[1]);
  }
  return keys;
}

const registered = { pt: new Map<string, string>(), en: new Map<string, string>() };
const used = new Map<string, string>();

for (const file of [...walk(join(ROOT, 'src')), join(ROOT, 'index.html')]) {
  let src: string;
  try {
    src = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const rel = relative(ROOT, file);
  let from = 0;
  for (;;) {
    const at = src.indexOf('registerStrings(', from);
    if (at < 0) break;
    const open = src.indexOf('{', at);
    const close = matchBrace(src, open);
    const obj = src.slice(open + 1, close);
    for (const lang of ['pt', 'en'] as const) {
      const lm = new RegExp(`\\b${lang}\\s*:\\s*\\{`).exec(obj);
      if (!lm) continue;
      const lOpen = lm.index + lm[0].length - 1;
      const lClose = matchBrace(obj, lOpen);
      for (const k of topLevelKeys(obj.slice(lOpen + 1, lClose))) registered[lang].set(k, rel);
    }
    from = close + 1;
  }
  // Usages are scanned without comments (doc examples such as t('key') are not real usages).
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');
  for (const m of code.matchAll(/\bt\(\s*['"]([\w.:-]+)['"]/g)) used.set(m[1]!, rel);
  for (const m of code.matchAll(/data-i18n(?:-[\w-]+)?=["']([\w.:-]+)["']/g)) used.set(m[1]!, rel);
  for (const m of code.matchAll(/['"]data-i18n(?:-[\w-]+)?['"]\s*:\s*['"]([\w.:-]+)['"]/g)) used.set(m[1]!, rel);
}

const problems: string[] = [];
for (const [key, file] of used) {
  if (!registered.pt.has(key)) problems.push(`missing pt: ${key} (used in ${file})`);
  if (!registered.en.has(key)) problems.push(`missing en: ${key} (used in ${file})`);
}
for (const [key, file] of registered.pt) if (!registered.en.has(key)) problems.push(`pt only: ${key} (${file})`);
for (const [key, file] of registered.en) if (!registered.pt.has(key)) problems.push(`en only: ${key} (${file})`);

const unused = [...registered.pt.keys()].filter((k) => !used.has(k));
console.log(`i18n: ${registered.pt.size} pt keys, ${registered.en.size} en keys, ${used.size} used literally, ${unused.length} only used dynamically or unused`);
if (problems.length) {
  for (const p of problems) console.error(`✖ ${p}`);
  process.exit(1);
}
console.log('✔ every key used exists in pt and en');
