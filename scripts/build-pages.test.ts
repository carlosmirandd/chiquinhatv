import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Channel, Grade } from '../src/types';
import {
  absolutizePage,
  buildXmltv,
  channelPage,
  escapeXml,
  normalizeSiteUrl,
  notFoundPage,
  siteUrlFrom,
  stampServiceWorker,
  SW_VERSIONED_FILES,
  xmltvChannelId,
  xmltvTime,
} from './build-pages';

const channel: Channel = {
  id: 'lofi-estudo',
  number: 401,
  name: { pt: 'Lo-fi <Estudo>', en: 'Lo-fi Study' },
  description: { pt: 'Batidas "lo-fi" & calma.', en: 'Lo-fi beats.' },
  lang: 'multi',
  category: 'music',
  timezone: 'America/Sao_Paulo',
  schedule: [
    { days: 'daily', start: '00:00', end: '12:00', program: 'radio' },
    { days: 'daily', start: '12:00', end: '24:00', program: 'jazz' },
  ],
  fallback: 'radio',
};

const grade: Grade = {
  version: 1,
  generatedAt: '2026-12-03T00:00:00Z',
  categories: [{ id: 'music', label: { pt: 'Música & Relax', en: 'Music & Relax' }, emoji: '🎧', color: '#e03141' }],
  programs: {
    radio: {
      id: 'radio',
      title: { pt: 'Rádio Lo-fi', en: 'Lo-fi Radio' },
      creator: 'Lofi Girl',
      creatorUrl: 'https://www.youtube.com/@LofiGirl',
      episodes: [{ id: 'jfKfPfyJRdk', title: 'x', duration: 0, live: true }],
    },
    jazz: { id: 'jazz', title: 'Jazz', episodes: [{ id: 'aaaaaaaaaaa', title: 'y', duration: 600 }] },
  },
  channels: [channel],
};

describe('site URL', () => {
  it('prefers SITE_URL, then CNAME, then the GitHub repository', () => {
    expect(siteUrlFrom({ SITE_URL: 'https://tv.example.com' })).toBe('https://tv.example.com/');
    expect(siteUrlFrom({ GITHUB_REPOSITORY: 'Ana/chiquinhatv' }, 'tv.example.com\n')).toBe('https://tv.example.com/');
    expect(siteUrlFrom({ GITHUB_REPOSITORY: 'Ana/chiquinhatv' })).toBe('https://ana.github.io/chiquinhatv/');
    expect(siteUrlFrom({ GITHUB_REPOSITORY: 'ana/ana.github.io' })).toBe('https://ana.github.io/');
    expect(siteUrlFrom({})).toBe('');
  });

  it('accepts a SITE_URL without a scheme (a bare domain), like the CNAME', () => {
    expect(siteUrlFrom({ SITE_URL: 'chiquinhatv.com.br' })).toBe('https://chiquinhatv.com.br/');
    expect(siteUrlFrom({ SITE_URL: ' tv.example.com/sub ' })).toBe('https://tv.example.com/sub/');
    expect(siteUrlFrom({ SITE_URL: 'http://localhost:4173/tv/' })).toBe('http://localhost:4173/tv/');
    expect(siteUrlFrom({}, 'https://tv.example.com/\n')).toBe('https://tv.example.com/');
    // Whatever is accepted can be parsed by main() (`new URL(siteUrl).pathname`).
    expect(new URL(siteUrlFrom({ SITE_URL: 'chiquinhatv.com.br' })).pathname).toBe('/');
  });

  it('ignores an unusable SITE_URL and falls back to the CNAME or the repository', () => {
    expect(normalizeSiteUrl('ftp://tv.example.com')).toBeNull();
    expect(normalizeSiteUrl('https://')).toBeNull();
    expect(normalizeSiteUrl('not a url')).toBeNull();
    expect(normalizeSiteUrl('https://tv.example.com/?a=1#x')).toBe('https://tv.example.com/');
    expect(siteUrlFrom({ SITE_URL: 'not a url', GITHUB_REPOSITORY: 'Ana/chiquinhatv' })).toBe('https://ana.github.io/chiquinhatv/');
    expect(siteUrlFrom({ SITE_URL: 'https://' }, 'tv.example.com')).toBe('https://tv.example.com/');
    expect(siteUrlFrom({ SITE_URL: 'not a url' })).toBe('');
  });
});

describe('XMLTV', () => {
  it('formats times in the channel timezone', () => {
    // 2026-12-03 22:00 UTC = 19:00 in São Paulo (UTC-3, no DST)
    expect(xmltvTime(Date.UTC(2026, 11, 3, 22, 0, 0), 'America/Sao_Paulo')).toBe('20261203190000 -0300');
    expect(xmltvTime(Date.UTC(2026, 11, 3, 22, 0, 0), 'UTC')).toBe('20261203220000 +0000');
    expect(xmltvTime(Date.UTC(2026, 6, 1, 12, 0, 0), 'Asia/Kolkata')).toBe('20260701173000 +0530');
  });

  it('escapes XML and drops control characters', () => {
    expect(escapeXml(`a & <b> "c" 'd'\u0007`)).toBe('a &amp; &lt;b&gt; &quot;c&quot; &apos;d&apos;');
  });

  it('lists channels and one programme per airing for the requested days', () => {
    const now = Date.UTC(2026, 11, 3, 13, 30); // 10:30 in São Paulo
    const xml = buildXmltv(grade, { siteUrl: 'https://x.dev/tv/', now, days: 3 });
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain(`<channel id="${xmltvChannelId(channel)}">`);
    expect(xml).toContain('<display-name lang="pt">Lo-fi &lt;Estudo&gt;</display-name>');
    expect(xml).toContain('<display-name>401</display-name>');
    expect(xml).toContain('<url>https://x.dev/tv/?canal=401</url>');
    expect(xml).toContain('<title lang="pt">Rádio Lo-fi</title>');
    expect(xml).toContain('<title lang="en">Lo-fi Radio</title>');
    expect(xml).toContain('<desc lang="pt">Vídeos de Lofi Girl no YouTube.</desc>');
    expect(xml).toContain('<category lang="pt">Música &amp; Relax</category>');
    // 3 days from 10:00 → airings: today 00-12 (overlaps), 12-24, then 2 per day… until 10:00 on day 3.
    const count = xml.split('<programme ').length - 1;
    expect(count).toBe(7);
    expect(xml).toContain('start="20261203000000 -0300" stop="20261203120000 -0300"');
    expect(xml.trimEnd().endsWith('</tv>')).toBe(true);
  });
});

describe('channel page', () => {
  it('previews the channel and redirects into the app', () => {
    const html = channelPage(channel, { siteUrl: 'https://x.dev/tv/', category: 'Música & Relax' });
    expect(html).toContain('<title>401 · Lo-fi &lt;Estudo&gt; — ChiquinhaTV</title>');
    expect(html).toContain('content="0; url=../../?canal=401"');
    expect(html).toContain('<meta property="og:image" content="https://x.dev/tv/og-image.png" />');
    expect(html).toContain('<meta property="og:url" content="https://x.dev/tv/c/401/" />');
    expect(html).toContain('Batidas &quot;lo-fi&quot; &amp; calma. Canal 401 (Música &amp; Relax) ao vivo');
    expect(html).toContain('location.replace("../../?canal=401"');
  });

  it('uses relative URLs when the site URL is unknown', () => {
    const html = channelPage(channel, { siteUrl: '' });
    expect(html).toContain('content="../../og-image.png"');
    expect(html).not.toContain('og:url');
    expect(html).not.toContain('canonical');
  });
});

describe('404 page', () => {
  const index = `<!doctype html><html><head><meta charset="UTF-8" /><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' https://www.youtube.com"><title>ChiquinhaTV — TV</title></head><body></body></html>`;

  it('moves the URL back to the app root before anything loads, allowed by a CSP hash', () => {
    const html = notFoundPage(index, '/chiquinhatv');
    const script = /<script>([^<]+)<\/script>/.exec(html)?.[1];
    expect(script).toBeTruthy();
    expect(script).toContain('"/chiquinhatv/"');
    const hash = createHash('sha256').update(script!).digest('base64');
    expect(html).toContain(`script-src 'self' 'sha256-${hash}' https://www.youtube.com`);
    expect(html.indexOf('<script>')).toBeLessThan(html.indexOf('Content-Security-Policy'));
    expect(html.indexOf('<meta charset')).toBeLessThan(html.indexOf('<script>'));
  });

  it('maps /c/<n>/ to ?canal=<n> in the normalizer script', () => {
    const script = /<script>([^<]+)<\/script>/.exec(notFoundPage(index, '/'))![1]!;
    const calls: string[] = [];
    const run = (pathname: string, search: string, hash: string) => {
      new Function('location', 'history', script)({ pathname, search, hash }, { replaceState: (_s: unknown, _t: string, url: string) => calls.push(url) });
      return calls.pop();
    };
    expect(run('/c/101/', '', '')).toBe('/?canal=101');
    expect(run('/c/101/', '?em=5', '#x')).toBe('/?em=5&canal=101#x');
    expect(run('/whatever/deep/path', '?canal=401', '')).toBe('/?canal=401');
  });
});

describe('link previews and service worker', () => {
  it('makes og:image absolute and adds canonical + og:url', () => {
    const html = `<head>\n    <meta property="og:type" content="website" />\n    <meta property="og:image" content="./og-image.png" />\n    <meta name="twitter:image" content="../og-image.png" />`;
    const out = absolutizePage(html, 'https://x.dev/tv/', 'kids/');
    expect(out).toContain('<link rel="canonical" href="https://x.dev/tv/kids/" />');
    expect(out).toContain('<meta property="og:url" content="https://x.dev/tv/kids/" />');
    expect(out).toContain('content="https://x.dev/tv/og-image.png"');
    expect(out).not.toContain('./og-image.png');
  });

  it('stamps the worker version', () => {
    expect(stampServiceWorker("const VERSION = '__BUILD_VERSION__';", '1.0.0-abc')).toBe("const VERSION = '1.0.0-abc';");
  });

  it('versions every page, manifest and script the worker keeps by name', () => {
    const root = new URL('../', import.meta.url);
    const sw = readFileSync(new URL('public/sw.js', root), 'utf8');
    const named = [...sw.matchAll(/\bat\('([^']+\.(?:html|webmanifest|js))'\)/g)].map((m) => m[1]!);
    expect(named).toEqual(expect.arrayContaining(['travar-tela.html', 'kids/manifest.webmanifest']));
    for (const file of named) expect(SW_VERSIONED_FILES).toContain(file);
    // Each one exists: a Vite entry at the repo root (index.html, kids/index.html) or a file copied from public/.
    for (const file of SW_VERSIONED_FILES) expect(existsSync(new URL(file, root)) || existsSync(new URL(`public/${file}`, root))).toBe(true);
  });
});
