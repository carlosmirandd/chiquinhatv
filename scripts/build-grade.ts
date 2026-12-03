/**
 * Builds public/grade.json from data/ and validates everything a broken schedule could break.
 *
 *   npm run grade:build      validate + write public/grade.json (needs data/metadata.json)
 *   npm run grade:check      validate the curation only (CI; works without metadata)
 *
 * data/metadata.json (titles, durations, availability) is YouTube API data: it is generated at deploy time by
 * `npm run grade:sync` (Data API key) or locally by `npm run grade:probe` (official player, no key) and never committed,
 * because API data may not be stored for more than 30 days.
 *
 * Errors stop the build; warnings do not. The weekly deploy runs unattended, so videos YouTube takes down must not
 * break it: a program left with no playable video is a warning (the scheduler airs the channel fallback in its
 * place), and only a channel with nothing playable at all, fallback included, is an error. In GitHub Actions the
 * warnings and errors are also annotations on the run page and a list in the job summary.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dayMatches } from '../src/core/schedule';
import { parseHHMM } from '../src/core/time';
import type { Channel, Episode, Grade, Program } from '../src/types';
import { annotate, appendStepSummary, summarySection } from './github-actions';
import {
  categoriesSchema,
  channelFileSchema,
  metadataSchema,
  type ChannelFile,
  type Metadata,
  type ProgramData,
} from './schema';

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const MAX_AGE_DAYS = 30;
const DAY_MS = 86_400_000;

/** Pastel palette for program cells (readable in light and dark themes). */
const PASTELS = ['#ffd6e0', '#d0e4ff', '#d1f2eb', '#fde2b8', '#e5dcff', '#fff1b8', '#cdeffd', '#ffe0cc', '#dff5c9', '#f3d9fa', '#d6e4e1', '#fbd5d5'];

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Pure helpers (tested in build-grade.test.ts)

export interface ExpandResult {
  episodes: Episode[];
  /** Problems worth the curator's attention (they do not stop the build). */
  notes: string[];
}

/**
 * A program's sources expanded into playable episodes with the metadata cache.
 *
 * A curated `live` source airs as live only while YouTube still reports it live. Once the stream ends, the id points
 * to a replay or a regular video, which the player would start from 0:00 on every device (live episodes are never
 * seeked): it is left out with a note, so the curator replaces it with the channel's current stream.
 */
export function expandProgram(p: ProgramData, metadata: Metadata, hasMetadata: boolean): ExpandResult {
  const notes: string[] = [];
  const ids: { id: string; type: ProgramData['sources'][number]['type'] }[] = [];
  for (const src of p.sources) {
    if (src.type === 'playlist') {
      const pl = metadata.playlists[src.id];
      if (!pl && hasMetadata) notes.push(`playlist ${src.id} is not in metadata.json (run npm run grade:sync)`);
      for (const id of pl?.videoIds ?? []) ids.push({ id, type: 'playlist' });
    } else ids.push({ id: src.id, type: src.type });
  }
  const min = p.filter?.minSeconds ?? 0;
  const max = p.filter?.maxSeconds ?? 0;
  const seen = new Set<string>(p.exclude);
  const episodes: Episode[] = [];
  for (const { id, type } of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const m = metadata.videos[id];
    if (!m) {
      if (hasMetadata && type !== 'playlist') notes.push(`${type} ${id} is not in metadata.json (check the id, then run npm run grade:sync)`);
      continue;
    }
    if (!m.ok) continue;
    if (m.live) {
      episodes.push({ id, title: m.title, duration: 0, live: true });
      continue;
    }
    if (type === 'live') {
      notes.push(`live source ${id} is no longer live (the stream ended): left out, replace it with the current stream`);
      continue;
    }
    if (m.duration <= 0 || m.duration < min || (max > 0 && m.duration > max)) continue;
    episodes.push({ id, title: m.title, duration: m.duration });
  }
  return { episodes, notes };
}

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * Gaps and overlaps among one day's blocks, in time order ("overlap 12:00-13:00", "gap 23:00-24:00"). It sweeps the
 * blocks the way dayBlocks() lays them out: sorted by start, a block that starts inside an earlier one is cut to
 * start when that one ends (or dropped when it is fully inside it), and every gap airs the fallback. Comparing only
 * the total minutes would miss an overlap and a gap of the same size. Blocks that end before they start are skipped
 * (they are errors of their own).
 */
export function scheduleIssues(blocks: readonly { start: string; end: string }[]): string[] {
  const spans = blocks
    .map((b) => [parseHHMM(b.start), parseHHMM(b.end)] as const)
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const issues: string[] = [];
  let cursor = 0;
  for (const [start, end] of spans) {
    if (start > cursor) issues.push(`gap ${hhmm(cursor)}-${hhmm(start)}`);
    else if (start < cursor) issues.push(`overlap ${hhmm(start)}-${hhmm(Math.min(cursor, end))}`);
    cursor = Math.max(cursor, end);
  }
  if (cursor < 1440) issues.push(`gap ${hhmm(cursor)}-24:00`);
  return issues;
}

export interface GradeBuildInput {
  categories: Grade['categories'];
  /** Channel files in a stable order: name and parsed JSON. */
  files: readonly { file: string; raw: unknown }[];
  metadata: Metadata;
  /** false for `grade:check` without data/metadata.json: episodes are then not checked. */
  hasMetadata: boolean;
  now: Date;
}

export interface GradeBuildResult {
  grade: Grade;
  /** The grade must not be published. */
  errors: string[];
  /** Published anyway; the curator should fix them. */
  warnings: string[];
}

export function buildGrade(input: GradeBuildInput): GradeBuildResult {
  const { metadata, hasMetadata, now } = input;
  const errors: string[] = [];
  const warnings: string[] = [];
  const channels: Channel[] = [];
  const programs: Record<string, Program> = {};
  const numbers = new Map<number, string>();

  const stale = Object.values(metadata.videos).filter((v) => now.getTime() - Date.parse(v.checkedAt) > MAX_AGE_DAYS * DAY_MS);
  if (stale.length) warnings.push(`${stale.length} video(s) not re-checked for more than ${MAX_AGE_DAYS} days (run npm run grade:sync)`);

  for (const { file, raw } of input.files) {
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

    const own: Record<string, Program> = {};
    const empty: string[] = [];
    for (const [pid, p] of Object.entries(c.programs)) {
      if (programs[pid]) errors.push(`${where}: program id "${pid}" is also used by another channel`);
      const { episodes, notes } = expandProgram(p, metadata, hasMetadata);
      for (const note of notes) warnings.push(`${where}: program "${pid}": ${note}`);
      if (!p.sources.length) errors.push(`${where}: program "${pid}" has no sources`);
      else if (!episodes.length && hasMetadata) empty.push(pid);
      const total = episodes.reduce((s, e) => s + (e.live ? 3600 : e.duration), 0);
      if (total > 0 && total < 3600 && !episodes.some((e) => e.live)) warnings.push(`${where}: program "${pid}" has only ${Math.round(total / 60)} min of video`);
      own[pid] = programs[pid] = {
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

    // Empty programs are replaced on air, exactly like dayBlocks() does it: by the fallback, or when the fallback is
    // empty too, by the first scheduled program that has something to play. Only a channel with neither is broken.
    if (hasMetadata) {
      const playable = (id: string) => (own[id]?.episodes.length ?? 0) > 0;
      const standIn = playable(c.fallback) ? c.fallback : c.schedule.find((b) => playable(b.program))?.program;
      if (!standIn) {
        errors.push(
          `${where}: nothing playable: no program of the schedule, fallback "${c.fallback}" included, has a playable video ` +
            `(run npm run grade:sync, then replace the sources in data/channels/${file})`,
        );
      } else {
        for (const pid of empty) {
          warnings.push(
            pid === c.fallback
              ? `${where}: fallback "${pid}" has no playable episodes: gaps and empty programs air "${standIn}" instead (replace its sources)`
              : `${where}: program "${pid}" has no playable episodes: "${standIn}" airs in its place (replace its sources)`,
          );
        }
      }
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

    // Gaps (aired by the fallback) and overlaps (clipped) are tolerated by the scheduler but are usually mistakes.
    // Days with the same problems are reported together.
    const byIssues = new Map<string, string[]>();
    for (let wd = 0; wd < 7; wd++) {
      const issues = scheduleIssues(c.schedule.filter((b) => dayMatches(b.days, wd)));
      if (!issues.length) continue;
      const key = issues.join(', ');
      byIssues.set(key, [...(byIssues.get(key) ?? []), WEEKDAYS[wd]!]);
    }
    for (const [issues, days] of byIssues) {
      warnings.push(
        `${where}: schedule ${days.length === 7 ? 'every day' : days.join(', ')}: ${issues} ` +
          `(gaps air the fallback; an overlapping block starts when the earlier one ends)`,
      );
    }

    channels.push(channel);
  }

  channels.sort((a, b) => a.number - b.number);
  if (!channels.length) errors.push('no channels found in data/channels');

  const grade: Grade = { version: 1, generatedAt: now.toISOString(), categories: input.categories, programs, channels };
  return { grade, errors, warnings };
}

// ---------------------------------------------------------------------------------------------------------------
// CLI

function main(): void {
  const ROOT = fileURLToPath(new URL('..', import.meta.url));
  const DATA = join(ROOT, 'data');
  const OUT = join(ROOT, 'public', 'grade.json');
  const checkOnly = process.argv.includes('--check');
  const errors: string[] = [];

  const loadJson = (path: string): unknown => {
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch (e) {
      errors.push(`${path}: invalid JSON (${(e as Error).message})`);
      return null;
    }
  };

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

  const dir = join(DATA, 'channels');
  const names = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
  const files: { file: string; raw: unknown }[] = [];
  for (const file of names) {
    const raw = loadJson(join(dir, file));
    if (raw) files.push({ file, raw });
  }

  const result = buildGrade({ categories, files, metadata, hasMetadata, now: new Date() });
  const { grade, warnings } = result;
  errors.push(...result.errors);

  if (warnings.length) {
    console.warn(`⚠ ${warnings.length} warning(s): the grade is still built, but fix these in data/channels:`);
    for (const w of warnings) console.warn(`  ⚠ ${w}`);
  }
  annotate('warning', 'Grade', warnings);
  annotate('error', 'Grade', errors);
  if (warnings.length || errors.length) {
    appendStepSummary(
      (errors.length ? summarySection(`Grade: ${errors.length} error(s), grade.json not written`, errors) : '') +
        (warnings.length ? summarySection(`Grade: ${warnings.length} warning(s)`, warnings) : ''),
    );
  }
  if (errors.length) {
    for (const e of errors) console.error(`✖ ${e}`);
    console.error(`\n${errors.length} error(s). grade.json was not written.`);
    process.exit(1);
  }

  const programs = Object.values(grade.programs);
  const episodes = programs.reduce((s, p) => s + p.episodes.length, 0);
  const hours = programs.reduce((s, p) => s + p.episodes.reduce((a, e) => a + e.duration, 0), 0) / 3600;
  console.log(`✔ ${grade.channels.length} channels, ${programs.length} programs, ${episodes} videos, ${hours.toFixed(0)} h of content`);

  if (!checkOnly) {
    writeFileSync(OUT, JSON.stringify(grade));
    console.log(`✔ wrote ${OUT}`);
  }
}

// Importable from tests without reading data/ or writing public/grade.json.
if (!process.env.VITEST) main();
