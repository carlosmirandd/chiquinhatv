/**
 * Builds public/grade.json from data/ and validates everything a broken schedule could break.
 *
 *   npm run grade:build      validate + write public/grade.json (needs data/metadata.json)
 *   npm run grade:check      validate the curation only (CI; works without metadata)
 *
 * data/metadata.json (titles, durations, availability) is YouTube API data: it is generated at deploy time by
 * `npm run grade:sync` (Data API key) or locally by `npm run grade:probe` (official player, no key) and never committed,
 * because API data may not be stored for more than 30 days.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dayBlocks } from '../src/core/schedule';
import { parseHHMM } from '../src/core/time';
import type { Channel, Grade, Program } from '../src/types';
import { categoriesSchema, channelFileSchema, metadataSchema, type ChannelFile, type Metadata } from './schema';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DATA = join(ROOT, 'data');
const OUT = join(ROOT, 'public', 'grade.json');
const checkOnly = process.argv.includes('--check');

/** Pastel palette for program cells (readable in light and dark themes). */
const PASTELS = ['#ffd6e0', '#d0e4ff', '#d1f2eb', '#fde2b8', '#e5dcff', '#fff1b8', '#cdeffd', '#ffe0cc', '#dff5c9', '#f3d9fa', '#d6e4e1', '#fbd5d5'];

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const errors: string[] = [];
const warnings: string[] = [];

function loadJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    errors.push(`${path}: invalid JSON (${(e as Error).message})`);
    return null;
  }
}

const categories = categoriesSchema.parse(loadJson(join(DATA, 'categories.json')));
const metaPath = join(DATA, 'metadata.json');
const hasMetadata = existsSync(metaPath);
if (!hasMetadata && !checkOnly) {
  console.error('✖ data/metadata.json not found. Run `npm run grade:sync` (with YOUTUBE_API_KEY) or `npm run grade:probe` first.');
  process.exit(1);
}
const metadata: Metadata = hasMetadata
  ? metadataSchema.parse(loadJson(metaPath))
  : { generatedAt: new Date(0).toISOString(), playlists: {}, videos: {} };
const MAX_AGE_DAYS = 30;
const stale = Object.entries(metadata.videos).filter(([, v]) => Date.now() - Date.parse(v.checkedAt) > MAX_AGE_DAYS * 86_400_000);
if (stale.length) warnings.push(`${stale.length} video(s) not re-checked for more than ${MAX_AGE_DAYS} days (run npm run grade:sync)`);

/** Expand a program's sources into playable episodes using the metadata cache. */
function expand(where: string, pid: string, p: ChannelFile['programs'][string]): Program['episodes'] {
  const ids: { id: string; live: boolean }[] = [];
  for (const src of p.sources) {
    if (src.type === 'playlist') {
      const pl = metadata.playlists[src.id];
      if (!pl && hasMetadata) warnings.push(`${where}: ${pid}: playlist ${src.id} not in metadata.json yet`);
      for (const id of pl?.videoIds ?? []) ids.push({ id, live: false });
    } else ids.push({ id: src.id, live: src.type === 'live' });
  }
  const min = p.filter?.minSeconds ?? 0;
  const max = p.filter?.maxSeconds ?? 0;
  const seen = new Set<string>(p.exclude);
  const out: Program['episodes'] = [];
  for (const { id, live } of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const m = metadata.videos[id];
    if (!m) continue;
    if (!m.ok) continue;
    if (live || m.live) {
      out.push({ id, title: m.title, duration: 0, live: true });
      continue;
    }
    if (m.duration <= 0 || m.duration < min || (max > 0 && m.duration > max)) continue;
    out.push({ id, title: m.title, duration: m.duration });
  }
  return out;
}

const dir = join(DATA, 'channels');
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
const channels: Channel[] = [];
const programs: Record<string, Program> = {};
const numbers = new Map<number, string>();

for (const file of files) {
  const raw = loadJson(join(dir, file));
  if (!raw) continue;
  const parsed = channelFileSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) errors.push(`${file}: ${issue.path.join('.')}: ${issue.message}`);
    continue;
  }
  const c: ChannelFile = parsed.data;
  const where = `${file} (${c.id})`;

  if (numbers.has(c.number)) errors.push(`${where}: number ${c.number} already used by ${numbers.get(c.number)}`);
  numbers.set(c.number, c.id);
  if (channels.some((x) => x.id === c.id)) errors.push(`${where}: duplicate channel id`);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: c.timezone });
  } catch {
    errors.push(`${where}: unknown timezone ${c.timezone}`);
  }

  for (const [pid, p] of Object.entries(c.programs)) {
    if (programs[pid]) errors.push(`${where}: program id "${pid}" is also used by another channel`);
    const episodes = expand(where, pid, p);
    if (!p.sources.length) errors.push(`${where}: program "${pid}" has no sources`);
    else if (!episodes.length && hasMetadata) errors.push(`${where}: program "${pid}" has no playable episodes (run npm run grade:sync)`);
    const total = episodes.reduce((s, e) => s + (e.live ? 3600 : e.duration), 0);
    if (total > 0 && total < 3600 && !episodes.some((e) => e.live)) warnings.push(`${where}: program "${pid}" has only ${Math.round(total / 60)} min of video`);
    programs[pid] = {
      id: pid,
      title: p.title,
      description: p.description,
      creator: p.creator,
      creatorUrl: p.creatorUrl,
      color: p.color ?? PASTELS[hash(pid) % PASTELS.length],
      episodes,
      sources: p.sources.map((s) => ({ type: s.type, id: s.id })),
    };
  }

  if (!c.programs[c.fallback]) errors.push(`${where}: fallback "${c.fallback}" is not one of its programs`);
  for (const b of c.schedule) {
    if (!c.programs[b.program]) errors.push(`${where}: block ${b.start}-${b.end} uses unknown program "${b.program}"`);
    if (parseHHMM(b.end) <= parseHHMM(b.start)) errors.push(`${where}: block ${b.start}-${b.end} ends before it starts (split blocks at midnight)`);
  }

  const channel: Channel = {
    id: c.id,
    number: c.number,
    name: c.name,
    description: c.description,
    lang: c.lang,
    category: c.category,
    timezone: c.timezone,
    tags: c.tags,
    schedule: c.schedule,
    fallback: c.fallback,
  };

  // Overlaps and gaps are tolerated by the scheduler (gaps → fallback) but are usually mistakes.
  for (let wd = 0; wd < 7; wd++) {
    const explicit = c.schedule.filter((b) => {
      const spec = b.days;
      return spec === 'daily' || (spec === 'weekdays' ? wd >= 1 && wd <= 5 : spec === 'weekend' ? wd === 0 || wd === 6 : spec.includes(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][wd] as never));
    });
    const minutes = explicit.reduce((s, b) => s + parseHHMM(b.end) - parseHHMM(b.start), 0);
    if (minutes !== 1440) {
      const blocks = dayBlocks(channel, programs, wd);
      const fill = blocks.filter((b) => b.programId === c.fallback).reduce((s, b) => s + b.end - b.start, 0);
      warnings.push(`${where}: weekday ${wd} schedule covers ${minutes} of 1440 min (gaps/overlaps; fallback fills ${fill} min)`);
    }
  }

  channels.push(channel);
}

channels.sort((a, b) => a.number - b.number);

if (!channels.length) errors.push('no channels found in data/channels');

for (const w of warnings) console.warn(`⚠ ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`✖ ${e}`);
  console.error(`\n${errors.length} error(s). grade.json was not written.`);
  process.exit(1);
}

const grade: Grade = { version: 1, generatedAt: new Date().toISOString(), categories, programs, channels };
const episodes = Object.values(programs).reduce((s, p) => s + p.episodes.length, 0);
const hours = Object.values(programs).reduce((s, p) => s + p.episodes.reduce((a, e) => a + e.duration, 0), 0) / 3600;
console.log(`✔ ${channels.length} channels, ${Object.keys(programs).length} programs, ${episodes} videos, ${hours.toFixed(0)} h of content`);

if (!checkOnly) {
  writeFileSync(OUT, JSON.stringify(grade));
  console.log(`✔ wrote ${OUT}`);
}
