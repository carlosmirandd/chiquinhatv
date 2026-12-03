/**
 * public/theme-init.js run in a sandbox with a minimal fake document: the saved theme is applied before the first
 * paint, and a chosen theme (now or later, from Settings) also drives the browser chrome: the theme-color metas
 * (PWA title/status bar) and the color-scheme meta.
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const SOURCE = readFileSync(new URL('../public/theme-init.js', import.meta.url), 'utf8');

type Observer = { cb: () => void; filter: string[] | undefined };

class FakeElement {
  readonly attrs = new Map<string, string>();
  constructor(
    readonly tag: string,
    init: Record<string, string> = {},
    private readonly observers: Observer[] = [],
  ) {
    for (const [k, v] of Object.entries(init)) this.attrs.set(k, v);
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string) {
    return this.attrs.has(name);
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value));
    this.changed(name);
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
    this.changed(name);
  }
  private changed(name: string) {
    for (const o of this.observers) if (!o.filter || o.filter.includes(name)) o.cb();
  }
}

/** One page load: the entry's metas, the saved prefs and the URL. */
function load(opts: { prefs?: object; metas: [string, string][]; search?: string }) {
  const observers: Observer[] = [];
  const root = Object.assign(new FakeElement('html', {}, observers), {
    lang: 'pt-BR',
    classes: new Set<string>(),
    classList: { add: (c: string) => root.classes.add(c) },
  });
  const metas = [
    ...opts.metas.map(
      ([content, scheme]) =>
        new FakeElement('meta', { name: 'theme-color', content, media: `(prefers-color-scheme: ${scheme})` }),
    ),
    new FakeElement('meta', { name: 'color-scheme', content: 'light dark' }),
  ];
  const byName = (sel: string) => {
    const name = /^meta\[name=["']?([\w-]+)["']?\]$/.exec(sel)?.[1];
    if (!name) throw new Error(`theme-init.test: unsupported selector ${sel}`);
    return metas.filter((m) => m.getAttribute('name') === name);
  };
  const sandbox = {
    document: {
      documentElement: root,
      querySelectorAll: byName,
      querySelector: (sel: string) => byName(sel)[0] ?? null,
    },
    localStorage: {
      getItem: (k: string) =>
        k === 'chiquinhatv:prefs:v1' && opts.prefs ? JSON.stringify(opts.prefs) : null,
    },
    location: { search: opts.search ?? '' },
    URLSearchParams,
    MutationObserver: class {
      constructor(private readonly cb: () => void) {}
      observe(target: unknown, init: { attributeFilter?: string[] }) {
        if (target === root) observers.push({ cb: this.cb, filter: init.attributeFilter });
      }
    },
  };
  runInNewContext(SOURCE, sandbox);
  return {
    root,
    themeColors: () =>
      metas.filter((m) => m.getAttribute('name') === 'theme-color').map((m) => m.getAttribute('content')),
    colorScheme: () => metas.find((m) => m.getAttribute('name') === 'color-scheme')!.getAttribute('content'),
  };
}

const APP: [string, string][] = [
  ['#f5f5f7', 'light'],
  ['#000000', 'dark'],
];
const KIDS: [string, string][] = [
  ['#e3f8ee', 'light'],
  ['#10291e', 'dark'],
];

describe('theme-init.js: the chosen theme also drives the browser chrome', () => {
  it('leaves everything to the system when no theme is chosen', () => {
    const page = load({ metas: APP });
    expect(page.root.getAttribute('data-theme')).toBeNull();
    expect(page.themeColors()).toEqual(['#f5f5f7', '#000000']);
    expect(page.colorScheme()).toBe('light dark');
  });

  it('applies a saved Dark before the first paint, title bar included, on a light system', () => {
    const page = load({ prefs: { theme: 'dark' }, metas: APP });
    expect(page.root.getAttribute('data-theme')).toBe('dark');
    expect(page.themeColors()).toEqual(['#000000', '#000000']);
    expect(page.colorScheme()).toBe('dark');
  });

  it('applies a saved Light on a dark system', () => {
    const page = load({ prefs: { theme: 'light' }, metas: APP });
    expect(page.themeColors()).toEqual(['#f5f5f7', '#f5f5f7']);
    expect(page.colorScheme()).toBe('light');
  });

  it('follows later changes from Settings, and gives the system back on Automatic', () => {
    const page = load({ metas: APP });
    page.root.setAttribute('data-theme', 'dark');
    expect(page.themeColors()).toEqual(['#000000', '#000000']);
    expect(page.colorScheme()).toBe('dark');
    page.root.setAttribute('data-theme', 'light');
    expect(page.themeColors()).toEqual(['#f5f5f7', '#f5f5f7']);
    page.root.removeAttribute('data-theme');
    expect(page.themeColors()).toEqual(['#f5f5f7', '#000000']);
    expect(page.colorScheme()).toBe('light dark');
  });

  it('gives the page its own colors back on Automatic after a saved theme', () => {
    const page = load({ prefs: { theme: 'dark' }, metas: APP });
    page.root.removeAttribute('data-theme');
    expect(page.themeColors()).toEqual(['#f5f5f7', '#000000']);
    expect(page.colorScheme()).toBe('light dark');
  });

  it("uses the entry's own colors (the kids app's mint)", () => {
    const page = load({ prefs: { theme: 'dark', kids: true }, metas: KIDS });
    expect(page.root.classes.has('kids')).toBe(true);
    expect(page.themeColors()).toEqual(['#10291e', '#10291e']);
  });
});
