/**
 * The scheduler: a pure, deterministic function of (grade, instant).
 *
 * There is no server deciding what is "on air". Every viewer computes the same answer from the same
 * schedule and the same clock, so the channel behaves like a broadcast:
 *
 *   1. The channel's day (in its own timezone) is split into blocks; gaps are filled with the fallback program.
 *   2. Each block ("airing") plays its program's episodes in a rotated order that depends only on the
 *      date and the block index, so the line-up changes every day but is identical for everybody.
 *   3. The episode and the second inside it come from `elapsed % totalDuration`.
 */
import type { Airing, Block, Channel, DayKey, DaySpec, Episode, LiveSlot, Program } from '../types';
import { addDays, dateKey, parseHHMM, zonedParts, zonedToEpoch } from './time';

export type Programs = Record<string, Program>;

const DAY_KEYS: DayKey[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_MS = 86_400_000;
const MIN_EPISODE_SECONDS = 1;
const DEFAULT_EPISODE_SECONDS = 600;

/** FNV-1a 32-bit: small, fast, stable across platforms. */
export function hashString(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function dayMatches(spec: DaySpec, weekday: number): boolean {
  if (spec === 'daily') return true;
  if (spec === 'weekdays') return weekday >= 1 && weekday <= 5;
  if (spec === 'weekend') return weekday === 0 || weekday === 6;
  const key = DAY_KEYS[weekday];
  return key !== undefined && spec.includes(key);
}

export interface DayBlock {
  start: number; // minutes 0-1440
  end: number;
  programId: string;
}

function programExists(programs: Programs, id: string | undefined): id is string {
  return !!id && !!programs[id] && programs[id].episodes.length > 0;
}

/**
 * The blocks of one weekday, sorted, clipped against each other and with every gap filled by the
 * fallback program, so the result always covers 00:00–24:00 exactly.
 */
export function dayBlocks(channel: Channel, programs: Programs, weekday: number): DayBlock[] {
  const fallback = programExists(programs, channel.fallback)
    ? channel.fallback
    : (channel.schedule.find((b) => programExists(programs, b.program))?.program ?? channel.fallback);

  const raw: DayBlock[] = [];
  for (const b of channel.schedule as Block[]) {
    if (!dayMatches(b.days, weekday)) continue;
    let start: number;
    let end: number;
    try {
      start = parseHHMM(b.start);
      end = parseHHMM(b.end);
    } catch {
      continue;
    }
    if (end <= start) continue;
    raw.push({ start, end, programId: programExists(programs, b.program) ? b.program : fallback });
  }
  raw.sort((a, b) => a.start - b.start || a.end - b.end);

  const out: DayBlock[] = [];
  let cursor = 0;
  for (const b of raw) {
    const start = Math.max(b.start, cursor);
    if (b.end <= start) continue; // fully overlapped by a previous block
    if (start > cursor) out.push({ start: cursor, end: start, programId: fallback });
    out.push({ start, end: b.end, programId: b.programId });
    cursor = b.end;
  }
  if (cursor < 1440) out.push({ start: cursor, end: 1440, programId: fallback });

  // Merge neighbours that air the same program, so the guide shows one cell.
  const merged: DayBlock[] = [];
  for (const b of out) {
    const last = merged[merged.length - 1];
    if (last && last.programId === b.programId && last.end === b.start) last.end = b.end;
    else merged.push({ ...b });
  }
  return merged;
}

/** Memo of computed days per (channel, programs) pair; both are treated as immutable once loaded. */
const dayCache = new WeakMap<Channel, { programs: Programs; days: Map<string, Airing[]> }>();

/** Airings of one calendar date of the channel (date expressed in the channel timezone). */
export function airingsForDate(channel: Channel, programs: Programs, year: number, month: number, day: number): Airing[] {
  const key = dateKey(year, month, day);
  let entry = dayCache.get(channel);
  if (!entry || entry.programs !== programs) {
    entry = { programs, days: new Map() };
    dayCache.set(channel, entry);
  }
  const hit = entry.days.get(key);
  if (hit) return hit;
  const computed = computeAiringsForDate(channel, programs, year, month, day, key);
  if (entry.days.size > 64) entry.days.clear();
  entry.days.set(key, computed);
  return computed;
}

function computeAiringsForDate(
  channel: Channel,
  programs: Programs,
  year: number,
  month: number,
  day: number,
  key: string,
): Airing[] {
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return dayBlocks(channel, programs, weekday)
    .filter((b) => programs[b.programId])
    .map((b, index) => ({
      channelId: channel.id,
      programId: b.programId,
      program: programs[b.programId] as Program,
      start: zonedToEpoch(year, month, day, b.start, channel.timezone),
      end: zonedToEpoch(year, month, day, b.end, channel.timezone),
      dateKey: key,
      index,
    }))
    .filter((a) => a.end > a.start);
}

/** All airings overlapping [from, to). */
export function airingsInRange(channel: Channel, programs: Programs, from: number, to: number): Airing[] {
  const first = zonedParts(from - DAY_MS / 2, channel.timezone);
  const days = Math.ceil((to - from) / DAY_MS) + 2;
  const out: Airing[] = [];
  for (let i = 0; i <= days; i++) {
    const d = addDays(first.year, first.month, first.day, i);
    for (const a of airingsForDate(channel, programs, d.year, d.month, d.day)) {
      if (a.end > from && a.start < to) out.push(a);
    }
  }
  out.sort((a, b) => a.start - b.start);
  // Join consecutive airings of the same program across midnight for display continuity is NOT done on
  // purpose: each day rotates its episodes independently.
  return out;
}

/** The airing on air at `t`, plus the next one. */
export function airingAt(channel: Channel, programs: Programs, t: number): { current: Airing | null; next: Airing | null } {
  const list = airingsInRange(channel, programs, t - DAY_MS, t + DAY_MS);
  const idx = list.findIndex((a) => a.start <= t && t < a.end);
  if (idx < 0) return { current: null, next: list.find((a) => a.start > t) ?? null };
  return { current: list[idx] ?? null, next: list[idx + 1] ?? null };
}

function episodeSeconds(e: Episode): number {
  return Math.max(MIN_EPISODE_SECONDS, Math.round(e.duration || DEFAULT_EPISODE_SECONDS));
}

/**
 * Episodes that can play in an airing: the program's episodes minus the ones known to be broken;
 * if none is left, the fallback program's; if still none, everything (better than a black screen).
 */
export function episodePool(channel: Channel, programs: Programs, programId: string, failed?: ReadonlySet<string>): Episode[] {
  const own = programs[programId]?.episodes ?? [];
  const ok = failed && failed.size ? own.filter((e) => !failed.has(e.id)) : own;
  if (ok.length) return ok;
  const fb = programs[channel.fallback]?.episodes ?? [];
  const fbOk = failed && failed.size ? fb.filter((e) => !failed.has(e.id)) : fb;
  if (fbOk.length) return fbOk;
  return own.length ? own : fb;
}

export interface TimelineEntry {
  episode: Episode;
  start: number;
  end: number;
}

function rotation(channel: Channel, airing: Airing, size: number): number {
  return size ? hashString(`${channel.id}|${airing.dateKey}|${airing.index}|${airing.programId}`) % size : 0;
}

/**
 * Episode line-up of an airing, from its start until its end (the last episode may be cut short,
 * like on TV). `limit` caps the number of entries.
 */
export function airingTimeline(
  channel: Channel,
  programs: Programs,
  airing: Airing,
  failed?: ReadonlySet<string>,
  limit = 500,
): TimelineEntry[] {
  const pool = episodePool(channel, programs, airing.programId, failed);
  if (!pool.length) return [];
  const out: TimelineEntry[] = [];
  const start0 = rotation(channel, airing, pool.length);
  if (pool.every((e) => e.live)) {
    const e = pool[start0] as Episode;
    return [{ episode: e, start: airing.start, end: airing.end }];
  }
  let t = airing.start;
  let i = 0;
  while (t < airing.end && out.length < limit) {
    const e = pool[(start0 + i) % pool.length] as Episode;
    const len = e.live ? (airing.end - t) / 1000 : episodeSeconds(e);
    const end = Math.min(airing.end, t + len * 1000);
    out.push({ episode: e, start: t, end });
    t = end;
    i++;
  }
  return out;
}

/** Exactly what is on air on `channel` at instant `t` (epoch ms). */
export function resolveSlot(
  channel: Channel,
  programs: Programs,
  t: number,
  failed?: ReadonlySet<string>,
): LiveSlot | null {
  const { current: airing, next: nextAiring } = airingAt(channel, programs, t);
  if (!airing) return null;
  const pool = episodePool(channel, programs, airing.programId, failed);
  if (!pool.length) return null;

  const start0 = rotation(channel, airing, pool.length);

  // Live streams fill the whole airing.
  if (pool.every((e) => e.live)) {
    const episode = pool[start0] as Episode;
    return {
      channel,
      airing,
      episode,
      episodeStart: airing.start,
      episodeEnd: airing.end,
      offset: (t - airing.start) / 1000,
      nextEpisode: null,
      nextAiring,
    };
  }

  // Mixed pools treat live entries as one-hour items so the cycle stays finite.
  const lengths = pool.map((e) => (e.live ? 3600 : episodeSeconds(e)));
  const total = lengths.reduce((a, b) => a + b, 0);
  const elapsed = (t - airing.start) / 1000;
  const cycles = Math.floor(elapsed / total);
  let cursor = elapsed - cycles * total;
  let base = airing.start + cycles * total * 1000;

  for (let step = 0; step < pool.length; step++) {
    const idx = (start0 + step) % pool.length;
    const len = lengths[idx] as number;
    if (cursor < len) {
      const episode = pool[idx] as Episode;
      const episodeStart = base;
      const rawEnd = episodeStart + len * 1000;
      const episodeEnd = Math.min(rawEnd, airing.end);
      const nextIdx = (idx + 1) % pool.length;
      const nextEpisode =
        rawEnd < airing.end ? { episode: pool[nextIdx] as Episode, start: rawEnd } : null;
      return { channel, airing, episode, episodeStart, episodeEnd, offset: cursor, nextEpisode, nextAiring };
    }
    cursor -= len;
    base += len * 1000;
  }
  return null; // unreachable with a non-empty pool
}

/** Localized text helper usable by both UI and scripts. */
export function pickText(text: string | { pt: string; en: string } | undefined, lang: 'pt' | 'en'): string {
  if (!text) return '';
  return typeof text === 'string' ? text : text[lang] || text.pt || text.en;
}
