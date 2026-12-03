/**
 * WCAG AA contrast of the design tokens. The tokens are read from tokens.css and the kids palette (kids.css) and
 * resolved the way the browser does for each look: light, dark (chosen or from the system), kids, kids + dark. Every
 * pair below is a real use; text needs 4.5:1 (WCAG 1.4.3), icons and other graphics 3:1 (1.4.11).
 *
 * Also checks the static privacy page (public/privacidade.html), which has its own small palette.
 *
 * `CONTRAST_REPORT=1 npx vitest run src/styles/contrast.test.ts` prints every ratio.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

// ---------- a tiny cascade: root-level custom properties only ----------

interface Rule {
  selectors: string[];
  media: string | null;
  decls: Map<string, string>;
}

interface Look {
  name: string;
  /** data-theme on <html> (null = follow the system). */
  theme: 'light' | 'dark' | null;
  osDark: boolean;
  kids: boolean;
}

const LOOKS: Look[] = [
  { name: 'light', theme: null, osDark: false, kids: false },
  { name: 'light (chosen, system dark)', theme: 'light', osDark: true, kids: false },
  { name: 'dark (chosen)', theme: 'dark', osDark: false, kids: false },
  { name: 'dark (system)', theme: null, osDark: true, kids: false },
  { name: 'kids', theme: null, osDark: false, kids: true },
  { name: 'kids + dark (chosen)', theme: 'dark', osDark: false, kids: true },
  { name: 'kids + dark (system)', theme: null, osDark: true, kids: true },
];

function parse(css: string): Rule[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: Rule[] = [];
  const walk = (text: string, media: string | null) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) break;
      const prelude = text.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      for (; j < text.length && depth; j++) {
        if (text[j] === '{') depth++;
        else if (text[j] === '}') depth--;
      }
      const body = text.slice(open + 1, j - 1);
      if (prelude.startsWith('@media')) walk(body, prelude.slice('@media'.length).trim());
      else if (!prelude.startsWith('@')) {
        const decls = new Map<string, string>();
        for (const d of body.split(';')) {
          const k = d.indexOf(':');
          if (k > 0) decls.set(d.slice(0, k).trim(), d.slice(k + 1).trim());
        }
        rules.push({ selectors: prelude.split(',').map((s) => s.trim()), media, decls });
      }
      i = j;
    }
  };
  walk(src, null);
  return rules;
}

const ROOT_SELECTOR =
  /^(:root|html)((?:\.[\w-]+|\[data-theme='(?:light|dark)'\]|:not\(\[data-theme='(?:light|dark)'\]\))*)$/;

/** Specificity of a root-level selector when it matches the look, else null. Other selectors are ignored. */
function rootMatch(selector: string, look: Look): number | null {
  if (!/^(:root|html)/.test(selector) || /\s/.test(selector)) return null;
  const m = ROOT_SELECTOR.exec(selector);
  if (!m) throw new Error(`contrast.test: unsupported root selector "${selector}"`);
  const parts = m[2]!.match(/\.[\w-]+|\[data-theme='\w+'\]|:not\(\[data-theme='\w+'\]\)/g) ?? [];
  for (const part of parts) {
    const theme = /'(\w+)'/.exec(part)?.[1];
    const ok = part.startsWith('.')
      ? part === '.kids' && look.kids
      : part.startsWith(':not')
        ? look.theme !== theme
        : look.theme === theme;
    if (!ok) return null;
  }
  return (m[1] === ':root' ? 10 : 1) + parts.length * 10;
}

function mediaMatch(media: string | null, look: Look): boolean {
  if (media === null) return true;
  if (media === '(prefers-color-scheme: dark)') return look.osDark;
  if (media === '(prefers-color-scheme: light)') return !look.osDark;
  return false; // reduced motion, print…: no colors there
}

/** The value of every root-level property for a look (specificity, then source order). */
function cascade(rules: Rule[], look: Look): Map<string, string> {
  const won = new Map<string, { spec: number; value: string }>();
  for (const rule of rules) {
    if (!mediaMatch(rule.media, look)) continue;
    let spec = -1;
    for (const s of rule.selectors) spec = Math.max(spec, rootMatch(s, look) ?? -1);
    if (spec < 0) continue;
    for (const [prop, value] of rule.decls) {
      const prev = won.get(prop);
      if (!prev || spec >= prev.spec) won.set(prop, { spec, value });
    }
  }
  return new Map([...won].map(([k, v]) => [k, v.value]));
}

// ---------- colors ----------

type RGBA = [number, number, number, number];

function splitArgs(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function color(expr: string, vars: Map<string, string>, depth = 0): RGBA {
  const e = expr.trim();
  if (depth > 30) throw new Error(`contrast.test: var() loop at ${e}`);
  const v = /^var\(\s*(--[\w-]+)\s*(?:,(.*))?\)$/.exec(e);
  if (v) {
    const value = vars.get(v[1]!) ?? v[2];
    if (value === undefined) throw new Error(`contrast.test: ${v[1]} is not defined`);
    return color(value, vars, depth + 1);
  }
  if (e === 'transparent') return [0, 0, 0, 0];
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(e);
  if (hex) {
    const h = hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join('') : hex[1]!;
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1) as RGBA;
  }
  const rgb = /^rgba?\((.*)\)$/.exec(e);
  if (rgb) {
    const [r, g, b, a] = splitArgs(rgb[1]!).map(Number);
    return [r!, g!, b!, a ?? 1];
  }
  const mix = /^color-mix\((.*)\)$/.exec(e);
  if (mix) {
    const [space, first, second] = splitArgs(mix[1]!);
    if (space !== 'in srgb' || !first || !second) throw new Error(`contrast.test: unsupported ${e}`);
    const part = (s: string) => {
      const m = /^(.*?)\s+([\d.]+)%$/.exec(s);
      return m
        ? { c: color(m[1]!, vars, depth + 1), p: Number(m[2]) }
        : { c: color(s, vars, depth + 1), p: undefined };
    };
    const a = part(first);
    const b = part(second);
    let pa = a.p ?? (b.p !== undefined ? 100 - b.p : 50);
    let pb = b.p ?? 100 - pa;
    const sum = pa + pb;
    const alphaScale = sum < 100 ? sum / 100 : 1;
    pa /= sum;
    pb /= sum;
    // Premultiplied interpolation (CSS Color 5): mixing with `transparent` keeps the hue and lowers the alpha.
    const alpha = a.c[3] * pa + b.c[3] * pb;
    if (alpha === 0) return [0, 0, 0, 0];
    const ch = (i: number) => (a.c[i]! * a.c[3] * pa + b.c[i]! * b.c[3] * pb) / alpha;
    return [ch(0), ch(1), ch(2), alpha * alphaScale];
  }
  throw new Error(`contrast.test: unsupported color ${e}`);
}

/** Layers painted bottom to top (the first must be opaque). */
function paint(layers: string[], vars: Map<string, string>): RGBA {
  let out: RGBA = [255, 255, 255, 1];
  for (const layer of layers) {
    const c = color(layer, vars);
    out = [0, 1, 2].map((i) => c[i]! * c[3] + out[i]! * (1 - c[3])).concat(1) as RGBA;
  }
  return out;
}

function luminance([r, g, b]: RGBA): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function ratio(fg: RGBA, bg: RGBA): number {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// ---------- the app's tokens ----------

const RULES = [...parse(read('./tokens.css')), ...parse(read('../ui/kids/kids.css'))];

/** Page surfaces that carry text: the page, cards, sheets, inputs. */
const SURFACES = ['var(--bg)', 'var(--surface)', 'var(--surface-2)', 'var(--bg-elevated)'];

interface Check {
  use: string;
  fg: string;
  /** Each entry is one background, painted bottom to top. */
  on: string[][];
  min: number;
  only?: (look: Look) => boolean;
}

const onSurfaces = (...over: string[]) => SURFACES.map((s) => [s, ...over]);

const CHECKS: Check[] = [
  // A11Y-06: hints, footer and attribution line, guide ruler and card meta, builder labels…
  { use: 'body text (--text)', fg: 'var(--text)', on: onSurfaces(), min: 4.5 },
  { use: 'secondary text (--text-2)', fg: 'var(--text-2)', on: onSurfaces(), min: 4.5 },
  {
    use: 'tertiary text (--text-3: hints, footer, guide meta)',
    fg: 'var(--text-3)',
    on: onSurfaces(),
    min: 4.5,
  },
  // A11Y-01: links, the creator attribution link, step numbers on the brand tint.
  {
    use: 'accent text (links, a.now-panel__creator, .about__step numbers)',
    fg: 'var(--accent)',
    on: [...onSurfaces(), ['var(--bg-elevated)', 'var(--brand-soft)']],
    min: 4.5,
  },
  {
    use: 'accent icons and markers (bells, tuned marker)',
    fg: 'var(--accent)',
    on: onSurfaces(),
    min: 3,
  },
  // A11Y-01: white text on filled accent surfaces (.btn--primary, builder step number, kids gate key, channel tiles,
  // the "tap to watch" circle, the chosen sleep-timer option, the guide's play buttons).
  {
    use: 'text on accent fills (.btn--primary, .now-panel__tile, .player-tile)',
    fg: 'var(--text-on-brand)',
    on: [['var(--accent-fill)'], ['color-mix(in srgb, var(--accent-fill) 88%, #000 12%)']],
    min: 4.5,
  },
  // A11Y-09: tinted badges and the kids link.
  {
    use: '.badge--live text on its tint',
    fg: 'var(--live-ink)',
    on: onSurfaces('color-mix(in srgb, var(--live) 14%, transparent)'),
    min: 4.5,
  },
  { use: 'live text on surfaces (builder duration)', fg: 'var(--live-ink)', on: onSurfaces(), min: 4.5 },
  {
    use: 'mint text on mint tint (.badge--mint, .header__link--kids, calm chip, kids day)',
    fg: 'var(--mint-strong)',
    on: [...SURFACES.map((s) => [s, 'var(--mint-soft)'])],
    min: 4.5,
  },
  {
    use: '.header__link--kids:hover',
    fg: 'var(--mint-strong)',
    on: [['var(--bg)', 'var(--mint-hover)']],
    min: 4.5,
    only: (look) => !look.kids, // the link to the kids area is not shown inside it
  },
  { use: 'mint text on surfaces', fg: 'var(--mint-strong)', on: onSurfaces(), min: 4.5 },
];

const hexOf = (c: RGBA) =>
  `#${c
    .slice(0, 3)
    .map((v) => Math.round(v).toString(16).padStart(2, '0'))
    .join('')}`;

function measure(rules: Rule[], looks: Look[], checks: Check[]) {
  const rows: { look: string; use: string; fg: string; bg: string; ratio: number; min: number }[] = [];
  for (const look of looks) {
    const vars = cascade(rules, look);
    for (const check of checks) {
      if (check.only && !check.only(look)) continue;
      const fg = color(check.fg, vars);
      if (fg[3] !== 1) throw new Error(`contrast.test: ${check.fg} is translucent in "${look.name}"`);
      for (const layers of check.on) {
        const bg = paint(layers, vars);
        rows.push({
          look: look.name,
          use: check.use,
          fg: hexOf(fg),
          bg: hexOf(bg),
          ratio: ratio(fg, bg),
          min: check.min,
        });
      }
    }
  }
  return rows;
}

function report(title: string, rows: ReturnType<typeof measure>) {
  if (!(globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.CONTRAST_REPORT)
    return;
  console.log(`\n${title}`);
  console.table(
    rows.map((r) => ({ ...r, ratio: Number(r.ratio.toFixed(2)), ok: r.ratio >= r.min ? 'yes' : 'NO' })),
  );
}

describe('design tokens meet WCAG AA contrast in every look', () => {
  const rows = measure(RULES, LOOKS, CHECKS);
  report('tokens', rows);

  for (const look of LOOKS) {
    it(look.name, () => {
      const failing = rows
        .filter((r) => r.look === look.name && r.ratio < r.min)
        .map((r) => `${r.use}: ${r.fg} on ${r.bg} = ${r.ratio.toFixed(2)} (needs ${r.min})`);
      expect(failing).toEqual([]);
    });
  }

  it('keeps the brand red itself for the logo and the live dot', () => {
    expect(cascade(RULES, LOOKS[0]!).get('--brand')).toBe('#e03141');
    expect(cascade(RULES, LOOKS[0]!).get('--live')).toBe('#e03141');
  });
});

describe('the browser-drawn parts follow the chosen theme (color-scheme)', () => {
  const scheme = (look: Look) => cascade(RULES, look).get('color-scheme');
  it('follows the system when no theme is chosen', () => {
    expect(scheme(LOOKS[0]!)).toBe('light dark');
    expect(scheme(LOOKS[3]!)).toBe('light dark');
  });
  it('is light when Light is chosen on a dark system, dark when Dark is chosen on a light one', () => {
    expect(scheme(LOOKS[1]!)).toBe('light');
    expect(scheme(LOOKS[2]!)).toBe('dark');
    expect(scheme(LOOKS[5]!)).toBe('dark');
  });
});

// ---------- the privacy page ----------

describe('privacy page (public/privacidade.html) links meet WCAG AA', () => {
  const html = read('../../public/privacidade.html');
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
  const rules = parse(style);
  const looks = LOOKS.filter((l) => l.theme === null && !l.kids);
  const rows = measure(rules, looks, [
    {
      use: 'links',
      fg: 'var(--link)',
      on: [['var(--bg)'], ['var(--surface)'], ['var(--brand-soft)']],
      min: 4.5,
    },
    {
      use: 'body text',
      fg: 'var(--text)',
      on: [['var(--bg)'], ['var(--surface)'], ['var(--brand-soft)']],
      min: 4.5,
    },
    {
      use: 'muted text',
      fg: 'var(--text-2)',
      on: [['var(--bg)'], ['var(--surface)'], ['var(--brand-soft)']],
      min: 4.5,
    },
  ]);
  report('privacidade.html', rows);

  it('paints links with the link color, not the brand red', () => {
    const a = rules.find((r) => r.selectors.includes('a') && r.media === null);
    expect(a?.decls.get('color')).toBe('var(--link)');
  });

  for (const look of looks) {
    it(look.name, () => {
      const failing = rows
        .filter((r) => r.look === look.name && r.ratio < r.min)
        .map((r) => `${r.use}: ${r.fg} on ${r.bg} = ${r.ratio.toFixed(2)}`);
      expect(failing).toEqual([]);
    });
  }
});
