/**
 * The two web app manifests (public/manifest.webmanifest and public/kids/manifest.webmanifest), resolved the way
 * browsers do it, for a deploy on a sub-path (GitHub Pages project site) and at a domain root.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../', import.meta.url);

interface Manifest {
  id: string;
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: { src: string; sizes: string; type: string; purpose?: string }[];
  shortcuts?: { name: string; url: string; icons?: { src: string }[] }[];
}

function load(rel: string): Manifest {
  return JSON.parse(readFileSync(new URL(`public/${rel}`, ROOT), 'utf8')) as Manifest;
}

/** URLs as a browser computes them (W3C Web App Manifest: `id` is resolved against the start URL's origin). */
function resolve(rel: string, site: string) {
  const json = load(rel);
  const manifestUrl = new URL(rel, site);
  const start = new URL(json.start_url, manifestUrl);
  return {
    json,
    start: start.href,
    scope: new URL(json.scope, manifestUrl).href,
    id: new URL(json.id, start.origin).href,
    icons: json.icons.map((i) => new URL(i.src, manifestUrl).href),
    shortcuts: (json.shortcuts ?? []).map((s) => ({ name: s.name, url: new URL(s.url, manifestUrl).href })),
  };
}

/** The file in public/ behind an icon URL of the site. */
function publicFile(url: string, site: string): URL {
  return new URL(`public/${url.slice(site.length)}`, ROOT);
}

describe.each(['https://u.github.io/chiquinhatv/', 'https://tv.example/'])('manifests served from %s', (site) => {
  const main = resolve('manifest.webmanifest', site);
  const kids = resolve('kids/manifest.webmanifest', site);

  it('keeps the main app at the root', () => {
    expect(main.scope).toBe(site);
    expect(main.start).toBe(`${site}?fonte=pwa`);
  });

  it('installs the kids area as its own app, scoped to /kids/', () => {
    expect(kids.json.name).toBe('ChiquinhaTV Infantil');
    expect(kids.json.short_name).toBe('Chiquinha Kids');
    expect(kids.json.display).toBe('standalone');
    expect(kids.scope).toBe(`${site}kids/`);
    expect(kids.start).toBe(`${site}kids/?fonte=pwa`);
    expect(kids.start.startsWith(kids.scope)).toBe(true);
    // A distinct identity: with the same id the browser would take it for the main app (already installed).
    expect(kids.id).not.toBe(main.id);
    expect(new URL(kids.id).pathname.endsWith('/kids/')).toBe(true);
  });

  it('uses the calm kids colors (mint theme, the kids page background)', () => {
    expect(kids.json.theme_color).toBe('#e3f8ee');
    expect(kids.json.background_color).toBe('#f0f6f3');
  });

  it('points every icon at a shipped file', () => {
    expect(kids.json.icons.map((i) => i.src.replace('../', ''))).toEqual(main.json.icons.map((i) => i.src));
    for (const url of [...main.icons, ...kids.icons]) {
      expect(url.startsWith(site)).toBe(true);
      expect(existsSync(publicFile(url, site))).toBe(true);
    }
  });

  it('opens the "Infantil" shortcut on the /kids/ entry', () => {
    const shortcut = main.shortcuts.find((s) => s.name === 'ChiquinhaTV Infantil');
    expect(shortcut?.url).toBe(`${site}kids/`);
    for (const s of main.shortcuts) expect(s.url.startsWith(main.scope)).toBe(true);
  });
});

describe('kids page', () => {
  it('links the kids manifest instead of the main one', () => {
    const html = readFileSync(new URL('kids/index.html', ROOT), 'utf8');
    expect(html).toContain('<link rel="manifest" href="/kids/manifest.webmanifest" />');
    expect(html).not.toContain('href="/manifest.webmanifest"');
  });
});
