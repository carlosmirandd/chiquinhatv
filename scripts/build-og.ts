/**
 * Renders the link-preview image (Open Graph / Twitter card), 1200×630, into public/og-image.png.
 *
 *   npm run og:build
 *
 * The picture is composed as an SVG (mascot logo from brand/logo.svg + wordmark + tagline + a tiny TV guide) and
 * rasterized with resvg. Fonts come from the system (Inter / SF / Segoe UI / DejaVu…), so the output may differ
 * slightly between machines: run it once after changing the brand and commit the PNG.
 */
import { Resvg } from '@resvg/resvg-js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'public', 'og-image.png');

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

/** Brand palette (same values as src/styles/tokens.css). */
const C = {
  bg: '#f5f5f7',
  text: '#1d1d1f',
  text2: '#5f5f66',
  brand: '#e03141',
  brandSoft: '#ffe4e4',
  mintSoft: '#e3f8ee',
  mint: '#a8e6c9',
  border: '#e4e4ea',
};

const FONT = "Inter, 'SF Pro Display', 'Segoe UI', 'Helvetica Neue', Arial, 'DejaVu Sans', sans-serif";

/** The logo's inner markup (without the outer <svg>), so it can be placed and scaled inside another SVG. */
export function logoInner(svg: string): string {
  return svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
}

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** A miniature program guide: two channel rows of pastel program cells and the red "now" line. */
function miniGuide(x: number, y: number, width: number): string {
  const rows: { cells: [number, string][] }[] = [
    { cells: [[0.22, '#ffd6e0'], [0.34, '#d0e4ff'], [0.18, '#fff1b8'], [0.26, '#d1f2eb']] },
    { cells: [[0.3, '#e5dcff'], [0.2, '#fde2b8'], [0.32, '#cdeffd'], [0.18, '#dff5c9']] },
  ];
  const rowH = 46;
  const gap = 8;
  let out = '';
  rows.forEach((row, r) => {
    let cx = x;
    const cy = y + r * (rowH + gap);
    for (const [fraction, color] of row.cells) {
      const w = width * fraction - gap;
      out += `<rect x="${cx.toFixed(1)}" y="${cy}" width="${w.toFixed(1)}" height="${rowH}" rx="12" fill="${color}"/>`;
      out += `<rect x="${(cx + 16).toFixed(1)}" y="${cy + 15}" width="${Math.min(110, w - 32).toFixed(1)}" height="8" rx="4" fill="${C.text}" opacity="0.28"/>`;
      out += `<rect x="${(cx + 16).toFixed(1)}" y="${cy + 28}" width="${Math.min(64, w - 32).toFixed(1)}" height="6" rx="3" fill="${C.text}" opacity="0.16"/>`;
      cx += width * fraction;
    }
  });
  const nowX = x + width * 0.31;
  const bottom = y + rows.length * (rowH + gap) - gap;
  out += `<rect x="${nowX - 1.5}" y="${y - 14}" width="3" height="${bottom - y + 22}" rx="1.5" fill="${C.brand}"/>`;
  out += `<circle cx="${nowX}" cy="${y - 16}" r="7" fill="${C.brand}"/>`;
  return out;
}

/** The whole card as SVG markup. Pure, so it can be inspected or tested without rendering. */
export function composeOgSvg(logoSvg: string): string {
  const logo = logoInner(logoSvg);
  const logoSize = 330;
  const logoX = 96;
  const logoY = (OG_HEIGHT - logoSize) / 2 - 10;
  const textX = 500;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">
  <defs>
    <pattern id="og-dots" width="30" height="30" patternUnits="userSpaceOnUse">
      <circle cx="15" cy="15" r="3.2" fill="${C.brand}"/>
    </pattern>
    <linearGradient id="og-fade" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#fff" stop-opacity="0"/>
      <stop offset="1" stop-color="#fff" stop-opacity="1"/>
    </linearGradient>
    <mask id="og-dots-mask">
      <rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="url(#og-fade)"/>
    </mask>
    <!-- Units are the logo's own (128 px box), scaled ×2.6 with it. -->
    <filter id="og-shadow" x="-40%" y="-40%" width="180%" height="180%">
      <feDropShadow dx="0" dy="5" stdDeviation="5" flood-color="#000" flood-opacity="0.14"/>
    </filter>
  </defs>

  <rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="${C.bg}"/>
  <rect x="${OG_WIDTH * 0.45}" width="${OG_WIDTH * 0.55}" height="${OG_HEIGHT}" fill="url(#og-dots)" opacity="0.07" mask="url(#og-dots-mask)"/>
  <rect x="0" y="${OG_HEIGHT - 10}" width="${OG_WIDTH}" height="10" fill="${C.brand}"/>

  <circle cx="${logoX + logoSize / 2}" cy="${logoY + logoSize / 2 + 8}" r="${logoSize / 2 + 26}" fill="${C.mintSoft}"/>
  <circle cx="${logoX + logoSize / 2}" cy="${logoY + logoSize / 2 + 8}" r="${logoSize / 2 + 26}" fill="none" stroke="${C.mint}" stroke-width="3" stroke-dasharray="2 14" stroke-linecap="round"/>
  <g filter="url(#og-shadow)" transform="translate(${logoX} ${logoY}) scale(${logoSize / 128})">${logo}</g>

  <g font-family="${FONT}">
    <rect x="${textX}" y="112" width="156" height="44" rx="22" fill="${C.brandSoft}"/>
    <circle cx="${textX + 26}" cy="134" r="7" fill="${C.brand}"/>
    <text x="${textX + 44}" y="141.5" font-size="20" font-weight="800" letter-spacing="2" fill="${C.brand}">${esc('AO VIVO')}</text>

    <text x="${textX - 4}" y="262" font-size="100" font-weight="800" letter-spacing="-3" fill="${C.text}">Chiquinha<tspan fill="${C.brand}">TV</tspan></text>
    <text x="${textX}" y="326" font-size="36" font-weight="600" fill="${C.text}">${esc('TV ao vivo com curadoria.')}</text>
    <text x="${textX}" y="374" font-size="30" font-weight="500" fill="${C.text2}">${esc('Sem cadastro, sem algoritmo.')}</text>
  </g>

  ${miniGuide(textX, 452, 600)}
</svg>`;
}

function main(): void {
  const logo = readFileSync(join(ROOT, 'brand', 'logo.svg'), 'utf8');
  const svg = composeOgSvg(logo);
  const png = new Resvg(svg, {
    fitTo: { mode: 'width', value: OG_WIDTH },
    background: C.bg,
    font: { loadSystemFonts: true, defaultFontFamily: 'Arial' },
    shapeRendering: 2,
    textRendering: 1,
  })
    .render()
    .asPng();
  writeFileSync(OUT, png);
  console.log(`✓ wrote public/og-image.png (${OG_WIDTH}×${OG_HEIGHT}, ${(png.length / 1024).toFixed(0)} KB)`);
}

// Importable from tests without rendering anything.
if (!process.env.VITEST) main();
