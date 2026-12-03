/**
 * Post-build step, run after `vite build` (see the "build" script):
 *
 *   dist/c/<number>/index.html  one share page per channel: its own title, description and Open Graph tags (so a
 *                               link to channel 401 previews as channel 401), then an instant redirect into the app
 *                               at ../../?canal=<number> (extra query parameters and the hash are kept)
 *   dist/guide.xml              XMLTV guide of every channel for the next 3 days (GUIDE_DAYS to change), computed with
 *                               the same scheduler the app uses
 *   dist/404.html               index.html for GitHub Pages' fallback: an unknown URL still boots the app (a tiny
 *                               script first moves the URL back to the app root so relative asset paths resolve)
 *   dist/sw.js                  stamped with a version hashed from the built pages, so every deploy updates it
 *   dist/sitemap.xml, robots    when the public URL is known; link previews (og:image, og:url, canonical) become
 *                               absolute too. The URL comes from SITE_URL, public/CNAME, or GITHUB_REPOSITORY (Actions).
 *
 * Without dist/grade.json (public/grade.json is generated from YouTube data at deploy time and git-ignored, so CI
 * builds the app without it) the channel pages and guide.xml are skipped with a warning; everything else is built.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { airingsInRange, pickText } from '../src/core/schedule';
import { tzOffset, zonedParts } from '../src/core/time';
import type { Channel, Grade, Program } from '../src/types';
import { annotate } from './github-actions';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist');
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

// ---------------------------------------------------------------------------------------------------------------
// Pure helpers (tested in build-pages.test.ts)

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** XML 1.0 text/attribute escaping, dropping control characters XML cannot carry. */
export function escapeXml(text: string): string {
  // eslint-disable-next-line no-control-regex
  return escapeHtml(text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')).replace(/&#39;/g, '&apos;');
}

/**
 * An http(s) site URL with a trailing slash, or null when `value` cannot be one. A bare domain ("tv.example.com",
 * as in a CNAME file) gets https://. Query and hash are dropped.
 */
export function normalizeSiteUrl(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname) return null;
  const path = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  return `${url.origin}${path}`;
}

/**
 * Public URL of the site (with a trailing slash), or '' when unknown.
 * Priority: SITE_URL › custom domain in public/CNAME › https://<owner>.github.io/<repo>/ from GITHUB_REPOSITORY.
 * A SITE_URL or CNAME that is not a usable URL is skipped (main() warns), so it cannot break the deploy.
 */
export function siteUrlFrom(env: Record<string, string | undefined>, cname?: string): string {
  const explicit = env.SITE_URL?.trim() ? normalizeSiteUrl(env.SITE_URL) : null;
  if (explicit) return explicit;
  const domain = cname?.trim() ? normalizeSiteUrl(cname) : null;
  if (domain) return domain;
  const repo = env.GITHUB_REPOSITORY?.trim();
  if (repo && /^[^/]+\/[^/]+$/.test(repo)) {
    const [owner, name] = repo.split('/') as [string, string];
    const host = `${owner.toLowerCase()}.github.io`;
    return name.toLowerCase() === host ? `https://${host}/` : `https://${host}/${name}/`;
  }
  return '';
}

/** XMLTV timestamp in the channel's own timezone: "20261203190000 -0300". */
export function xmltvTime(ms: number, timeZone: string): string {
  const p = zonedParts(ms, timeZone);
  const offsetMin = Math.round(tzOffset(ms, timeZone) / 60_000);
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  const pad = (n: number, size = 2) => String(n).padStart(size, '0');
  return `${pad(p.year, 4)}${pad(p.month)}${pad(p.day)}${pad(p.hour)}${pad(p.minute)}${pad(p.second)} ${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`;
}

/** Stable XMLTV channel id. */
export function xmltvChannelId(channel: Channel): string {
  return `${channel.id}.chiquinhatv`;
}

export interface PageOptions {
  /** Absolute site URL ('' = unknown: relative URLs are used). */
  siteUrl: string;
  /** Category label of the channel, if any. */
  category?: string;
}

/** Share page of one channel: previews like the channel, then lands in the app tuned to it. */
export function channelPage(channel: Channel, opts: PageOptions): string {
  const name = pickText(channel.name, 'pt');
  const number = channel.number;
  const target = `../../?canal=${number}`;
  const where = opts.category ? `Canal ${number} (${opts.category})` : `Canal ${number}`;
  const description = [pickText(channel.description, 'pt'), `${where} ao vivo na ChiquinhaTV: sem cadastro, sem algoritmo.`]
    .filter(Boolean)
    .join(' ');
  const title = `${number} · ${name} — ChiquinhaTV`;
  const image = opts.siteUrl ? `${opts.siteUrl}og-image.png` : '../../og-image.png';
  const abs = (path: string) => (opts.siteUrl ? `${opts.siteUrl}${path}` : '');
  const redirect = `(function(){var q=location.search.replace(/^\\?/,'');location.replace(${JSON.stringify(target)}+(q?'&'+q:'')+location.hash);})();`;

  const meta = [
    `<meta charset="utf-8" />`,
    `<meta name="viewport" content="width=device-width, initial-scale=1" />`,
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(description)}" />`,
    opts.siteUrl ? `<link rel="canonical" href="${escapeHtml(abs(`?canal=${number}`))}" />` : '',
    `<meta name="theme-color" content="#f5f5f7" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="ChiquinhaTV" />`,
    `<meta property="og:locale" content="pt_BR" />`,
    `<meta property="og:title" content="${escapeHtml(`Canal ${number} · ${name}`)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    opts.siteUrl ? `<meta property="og:url" content="${escapeHtml(abs(`c/${number}/`))}" />` : '',
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="ChiquinhaTV: TV ao vivo com curadoria" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(`Canal ${number} · ${name}`)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
    `<link rel="icon" href="../../icons/logo.svg" type="image/svg+xml" />`,
    `<meta http-equiv="refresh" content="0; url=${escapeHtml(target)}" />`,
    `<script>${redirect}</script>`,
  ].filter(Boolean);

  return `<!doctype html>
<html lang="pt-BR">
  <head>
    ${meta.join('\n    ')}
    <style>
      :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f5f7; color: #1d1d1f; }
      main { display: grid; gap: 12px; justify-items: center; padding: 32px; text-align: center; }
      a { color: #e03141; font-weight: 600; }
      @media (prefers-color-scheme: dark) { body { background: #000; color: #f5f5f7; } a { color: #ff5a66; } }
    </style>
  </head>
  <body>
    <main>
      <img src="../../icons/logo.svg" alt="" width="72" height="72" />
      <p>Sintonizando o canal ${number}…</p>
      <a href="${escapeHtml(target)}">Abrir ${escapeHtml(name)} na ChiquinhaTV</a>
    </main>
  </body>
</html>
`;
}

export interface XmltvOptions {
  siteUrl: string;
  /** Generation instant (epoch ms). */
  now: number;
  days: number;
}

/** XMLTV document (http://wiki.xmltv.org/index.php/XMLTVFormat) with one <programme> per airing. */
export function buildXmltv(grade: Grade, opts: XmltvOptions): string {
  const from = Math.floor(opts.now / HOUR_MS) * HOUR_MS;
  const to = from + opts.days * DAY_MS;
  const categories = new Map(grade.categories.map((c) => [c.id, c]));
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE tv SYSTEM "xmltv.dtd">',
    `<tv date="${xmltvTime(opts.now, 'UTC')}" source-info-name="ChiquinhaTV"${opts.siteUrl ? ` source-info-url="${escapeXml(opts.siteUrl)}"` : ''} generator-info-name="ChiquinhaTV build-pages">`,
  ];

  for (const channel of grade.channels) {
    lines.push(`  <channel id="${escapeXml(xmltvChannelId(channel))}">`);
    lines.push(`    <display-name lang="pt">${escapeXml(pickText(channel.name, 'pt'))}</display-name>`);
    const en = pickText(channel.name, 'en');
    if (en !== pickText(channel.name, 'pt')) lines.push(`    <display-name lang="en">${escapeXml(en)}</display-name>`);
    lines.push(`    <display-name>${channel.number}</display-name>`);
    if (opts.siteUrl) {
      lines.push(`    <icon src="${escapeXml(`${opts.siteUrl}icons/icon-192.png`)}" />`);
      lines.push(`    <url>${escapeXml(`${opts.siteUrl}?canal=${channel.number}`)}</url>`);
    }
    lines.push('  </channel>');
  }

  for (const channel of grade.channels) {
    const category = categories.get(channel.category);
    for (const airing of airingsInRange(channel, grade.programs, from, to)) {
      const program: Program = airing.program;
      lines.push(
        `  <programme start="${xmltvTime(airing.start, channel.timezone)}" stop="${xmltvTime(airing.end, channel.timezone)}" channel="${escapeXml(xmltvChannelId(channel))}">`,
      );
      for (const lang of ['pt', 'en'] as const) {
        const title = pickText(program.title, lang);
        if (lang === 'pt' || title !== pickText(program.title, 'pt')) lines.push(`    <title lang="${lang}">${escapeXml(title)}</title>`);
      }
      for (const lang of ['pt', 'en'] as const) {
        const desc = [pickText(program.description, lang), creditLine(program, lang)].filter(Boolean).join(' ');
        if (desc) lines.push(`    <desc lang="${lang}">${escapeXml(desc)}</desc>`);
      }
      if (category) {
        lines.push(`    <category lang="pt">${escapeXml(category.label.pt)}</category>`);
        lines.push(`    <category lang="en">${escapeXml(category.label.en)}</category>`);
      }
      if (program.creatorUrl) lines.push(`    <url>${escapeXml(program.creatorUrl)}</url>`);
      lines.push('  </programme>');
    }
  }
  lines.push('</tv>', '');
  return lines.join('\n');
}

function creditLine(program: Program, lang: 'pt' | 'en'): string {
  if (!program.creator) return '';
  return lang === 'pt' ? `Vídeos de ${program.creator} no YouTube.` : `Videos by ${program.creator} on YouTube.`;
}

/**
 * GitHub Pages serves 404.html at whatever URL was requested. The app uses relative asset URLs (base "./"), so the
 * page first moves the URL back to the app root (keeping query and hash; /c/<n>/ becomes ?canal=<n>) with
 * history.replaceState, before any asset is requested. The inline script is allowed in the CSP by its hash.
 */
export function notFoundPage(indexHtml: string, basePath: string): string {
  const base = basePath.endsWith('/') ? basePath : `${basePath}/`;
  const script =
    `(function(){var b=${JSON.stringify(base)},p=location.pathname;if(p.indexOf(b)!==0)b='/';` +
    `var q=location.search,m=/^c\\/(\\d+)/.exec(p.slice(b.length));if(m)q=(q?q+'&':'?')+'canal='+m[1];` +
    `history.replaceState(null,'',b+q+location.hash);})();`;
  const hash = createHash('sha256').update(script).digest('base64');
  // Right after <meta charset> (which has to come first), before any URL in the page is resolved.
  const tag = `<script>${script}</script>`;
  const charset = /<meta charset="[^"]*"\s*\/?>/i;
  let html = charset.test(indexHtml)
    ? indexHtml.replace(charset, (m) => `${m}\n    ${tag}`)
    : indexHtml.replace(/<head>/i, `<head>\n    ${tag}`);
  html = html.replace(/script-src 'self'/, `script-src 'self' 'sha256-${hash}'`);
  html = html.replace(/<title>[^<]*<\/title>/i, '<title>ChiquinhaTV</title>');
  return html;
}

/** Make link previews absolute (crawlers do not resolve relative og:image) and add canonical / og:url. */
export function absolutizePage(html: string, siteUrl: string, pagePath: string): string {
  const pageUrl = `${siteUrl}${pagePath}`;
  return html
    .replace(/(property="og:image" content=")[^"]*og-image\.png"/, `$1${siteUrl}og-image.png"`)
    .replace(/(name="twitter:image" content=")[^"]*og-image\.png"/, `$1${siteUrl}og-image.png"`)
    .replace(
      /(\s*)<meta property="og:type"/,
      `$1<link rel="canonical" href="${escapeHtml(pageUrl)}" />$1<meta property="og:url" content="${escapeHtml(pageUrl)}" />$1<meta property="og:type"`,
    );
}

export function sitemap(siteUrl: string, paths: string[], date: string): string {
  const urls = paths.map((p) => `  <url><loc>${escapeXml(`${siteUrl}${p}`)}</loc><lastmod>${date}</lastmod></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

/** The service worker template carries the placeholder '__BUILD_VERSION__'. */
export function stampServiceWorker(source: string, version: string): string {
  return source.replace(/__BUILD_VERSION__/g, version);
}

/**
 * Built files whose content goes into the service worker version: the pages and files it precaches by name
 * (SHELL_PAGES / SHELL_FILES in public/sw.js) and the worker itself. The hashed bundles change the pages that load them.
 */
export const SW_VERSIONED_FILES: readonly string[] = [
  'index.html',
  'kids/index.html',
  'privacidade.html',
  'travar-tela.html',
  'manifest.webmanifest',
  'kids/manifest.webmanifest',
  'theme-init.js',
  'sw.js',
];

// ---------------------------------------------------------------------------------------------------------------
// Build

function main(): void {
  const indexPath = join(DIST, 'index.html');
  if (!existsSync(indexPath)) {
    console.error('✖ dist/index.html not found: run `vite build` first.');
    process.exit(1);
  }
  const read = (rel: string) => readFileSync(join(DIST, rel), 'utf8');
  const write = (rel: string, content: string) => {
    const file = join(DIST, rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, content);
  };

  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string };
  const cnamePath = join(ROOT, 'public', 'CNAME');
  const cname = existsSync(cnamePath) ? readFileSync(cnamePath, 'utf8') : undefined;
  for (const [name, value] of [['SITE_URL', process.env.SITE_URL], ['public/CNAME', cname]] as const) {
    if (value?.trim() && !normalizeSiteUrl(value)) {
      const message = `${name} "${value.trim()}" is not a usable http(s) URL and was ignored (e.g. https://tv.example.com/)`;
      console.warn(`⚠ ${message}`);
      annotate('warning', 'Site URL', [message]);
    }
  }
  const siteUrl = siteUrlFrom(process.env, cname);
  const basePath = process.env.BASE_PATH || (siteUrl ? new URL(siteUrl).pathname : '/');
  const grade: Grade | null = existsSync(join(DIST, 'grade.json')) ? (JSON.parse(read('grade.json')) as Grade) : null;
  if (!grade) {
    console.warn(
      '⚠ dist/grade.json not found (public/grade.json is built by `npm run grade:build`): skipping the channel pages and guide.xml.',
    );
  }
  const days = Math.max(1, Math.min(14, Number(process.env.GUIDE_DAYS) || 3));
  const kidsPage = existsSync(join(DIST, 'kids', 'index.html'));

  // Absolute link previews when the public URL is known.
  if (siteUrl) {
    write('index.html', absolutizePage(read('index.html'), siteUrl, ''));
    if (kidsPage) write('kids/index.html', absolutizePage(read('kids/index.html'), siteUrl, 'kids/'));
  }

  // One share page per channel, and the XMLTV guide.
  let guide = '';
  if (grade) {
    const categories = new Map(grade.categories.map((c) => [c.id, c]));
    for (const channel of grade.channels) {
      write(`c/${channel.number}/index.html`, channelPage(channel, { siteUrl, category: categories.get(channel.category)?.label.pt }));
    }
    guide = buildXmltv(grade, { siteUrl, now: Date.now(), days });
    write('guide.xml', guide);
  }

  // GitHub Pages fallback.
  write('404.html', notFoundPage(read('index.html'), basePath));

  // Search engines.
  if (siteUrl) {
    const paths = ['', 'privacidade.html', 'travar-tela.html', ...(kidsPage ? ['kids/'] : [])];
    write('sitemap.xml', sitemap(siteUrl, paths, new Date().toISOString().slice(0, 10)));
    if (existsSync(join(DIST, 'robots.txt'))) appendFileSync(join(DIST, 'robots.txt'), `\nSitemap: ${siteUrl}sitemap.xml\n`);
  }

  // Service worker version: changes whenever a page, a static help page, a manifest or the worker itself changes.
  let swVersion = '';
  if (existsSync(join(DIST, 'sw.js'))) {
    const hash = createHash('sha256');
    for (const rel of SW_VERSIONED_FILES) {
      if (existsSync(join(DIST, rel))) hash.update(rel).update(read(rel));
    }
    swVersion = `${pkg.version}-${hash.digest('hex').slice(0, 10)}`;
    write('sw.js', stampServiceWorker(read('sw.js'), swVersion));
  }

  const programmes = guide.split('<programme ').length - 1;
  console.log(
    [
      grade ? `✓ ${grade.channels.length} channel page(s) in dist/c/` : '· no grade.json: no channel pages',
      grade ? `✓ dist/guide.xml (${programmes} programme(s), ${days} day(s))` : '· no grade.json: no guide.xml',
      `✓ dist/404.html (base ${basePath})`,
      siteUrl ? `✓ dist/sitemap.xml + absolute link previews for ${siteUrl}` : '· site URL unknown (set SITE_URL): link previews stay relative, no sitemap',
      swVersion ? `✓ dist/sw.js version ${swVersion}` : '· dist/sw.js not found',
    ].join('\n'),
  );
}

// Importable from tests without touching dist/.
if (!process.env.VITEST) main();
