/**
 * Renders brand/logo.svg into the PNG icons used by the PWA manifest and iOS.
 * Run once after changing the logo: `npx tsx scripts/build-icons.ts`.
 */
import { Resvg } from '@resvg/resvg-js';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';

const logo = readFileSync('brand/logo.svg', 'utf8');
const inner = logo.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');

/** Logo centred on a solid square (maskable icons need a safe zone of ~80%). */
function framed(bg: string, scale: number): string {
  const size = 128;
  const s = scale;
  const offset = (size - size * s) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="${bg}"/><g transform="translate(${offset} ${offset}) scale(${s})">${inner}</g></svg>`;
}

function png(svg: string, width: number, file: string): void {
  const out = new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng();
  writeFileSync(file, out);
  console.log(`wrote ${file}`);
}

mkdirSync('public/icons', { recursive: true });
copyFileSync('brand/logo.svg', 'public/icons/logo.svg');
png(logo, 192, 'public/icons/icon-192.png');
png(logo, 512, 'public/icons/icon-512.png');
png(framed('#fff4f0', 0.72), 512, 'public/icons/icon-maskable-512.png');
png(framed('#fff4f0', 0.82), 180, 'public/icons/apple-touch-icon.png');
png(framed('#111113', 0.6), 1280, 'public/icons/tv-banner-source.png');
