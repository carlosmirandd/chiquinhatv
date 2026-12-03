/**
 * The viewer's own channels ("Meus canais"): data model, validation of stored data and conversion to the grade
 * types the scheduler understands. Pure functions only (no DOM, no storage access), so all of it is unit-tested.
 *
 * A user channel is a list of videos (each one coming from a pasted "source": a playlist or a single video) and a
 * simple schedule: either one program looping 24 h a day, or four periods of the day (Madrugada, Manhã, Tarde,
 * Noite), each airing the videos of the sources ticked for it.
 *
 * YouTube Developer Policies (binding for this file):
 * - Titles, authors and durations obtained from YouTube carry a timestamp and are dropped after 30 days. With the
 *   Worker they are refreshed weekly; without it only ids and the durations measured by the player are kept, and
 *   titles are fetched from oEmbed for display (session cache, never persisted here).
 */
import type { Channel, Episode, L10n, Lang, Program, ProgramSource } from '../types';
import { isPlaylistId, isVideoId } from './youtubeUrls';

export const USER_CHANNELS_KEY = 'chiquinhatv:user-channels:v1';
export const DURATIONS_KEY = 'chiquinhatv:durations:v1';
export const STORAGE_VERSION = 1;

export const LIMITS = {
  name: 40,
  description: 140,
  programTitle: 40,
  /** Titles/authors coming from YouTube (display only). */
  videoTitle: 200,
  author: 100,
  channels: 60,
  sources: 80,
  videos: 300,
} as const;

/** Duration used while the real one is unknown (healed by the player, see `learnDuration`). */
export const ESTIMATED_DURATION = 600;
/** Longest accepted duration (24 h); anything else is treated as bogus. */
export const MAX_DURATION = 86_400;
const DAY = 86_400_000;
/** With the Worker, YouTube metadata older than this is re-resolved. */
export const REFRESH_AFTER_MS = 7 * DAY;
/** YouTube API data may not be stored longer than this. */
export const MAX_DATA_AGE_MS = 30 * DAY;

export type ChannelLang = Lang | 'multi';
export type ScheduleMode = 'loop' | 'periods';
export type PeriodKey = 'night' | 'morning' | 'afternoon' | 'evening';
export type ProgramSlot = 'all' | PeriodKey;
/** `p:<playlistId>` or `v:<videoId>`. */
export type SourceKey = string;

export interface UserSource {
  type: 'playlist' | 'video';
  id: string;
  /** Playlist title from the Worker (YouTube data: kept with `fetchedAt`, at most 30 days). */
  title?: string;
  fetchedAt?: number;
}

export interface UserVideo {
  id: string;
  /** The source (pasted link) this video came from. */
  src: SourceKey;
  /** From the Worker (YouTube Data API), with `fetchedAt`. */
  title?: string;
  author?: string;
  live?: boolean;
  fetchedAt?: number;
  /** Real length in seconds (from the Worker or measured by the player); absent = unknown (estimated). */
  duration?: number;
  durationAt?: number;
}

export interface UserProgram {
  slot: ProgramSlot;
  /** Typed by the viewer; empty = default name. */
  title: string;
  /** Sources aired in this slot (periods mode). Unused for 'all', which always airs every video. */
  sources: SourceKey[];
}

export interface UserChannel {
  /** `u-<random>` */
  id: string;
  /** 900+ */
  number: number;
  name: string;
  description?: string;
  emoji: string;
  color: string;
  lang: ChannelLang;
  /** IANA timezone in which the periods are defined (the viewer's own). */
  timezone: string;
  mode: ScheduleMode;
  sources: UserSource[];
  /** In airing order. */
  videos: UserVideo[];
  /** Always the five slots, in PROGRAM_SLOTS order. */
  programs: UserProgram[];
  createdAt: number;
  updatedAt: number;
}

export interface Period {
  key: PeriodKey;
  start: string;
  end: string;
  emoji: string;
  label: L10n;
  /** Default program name for the period. */
  program: L10n;
}

export const PERIODS: readonly Period[] = [
  {
    key: 'night',
    start: '00:00',
    end: '06:00',
    emoji: '🌙',
    label: { pt: 'Madrugada', en: 'Late night' },
    program: { pt: 'Sessão da madrugada', en: 'Late-night session' },
  },
  {
    key: 'morning',
    start: '06:00',
    end: '12:00',
    emoji: '🌅',
    label: { pt: 'Manhã', en: 'Morning' },
    program: { pt: 'Sessão da manhã', en: 'Morning session' },
  },
  {
    key: 'afternoon',
    start: '12:00',
    end: '18:00',
    emoji: '☀️',
    label: { pt: 'Tarde', en: 'Afternoon' },
    program: { pt: 'Sessão da tarde', en: 'Afternoon session' },
  },
  {
    key: 'evening',
    start: '18:00',
    end: '24:00',
    emoji: '🌆',
    label: { pt: 'Noite', en: 'Evening' },
    program: { pt: 'Sessão da noite', en: 'Evening session' },
  },
];

export const PROGRAM_SLOTS: readonly ProgramSlot[] = ['all', 'night', 'morning', 'afternoon', 'evening'];

/** Curated, family-friendly emoji for the channel "logo". */
export const EMOJIS: readonly string[] = [
  '📺', '🦕', '🚀', '🎨', '🎵', '🐶', '🐱', '🦄', '🌈', '⭐', '🌙', '🧸',
  '📚', '🔬', '💻', '🎮', '⚽', '🍳', '🌱', '🐠', '🎬', '😂', '🧘', '✈️',
];

/** Pastel palette (readable dark text in light mode; mixed with the surface in dark mode). */
export const COLORS: readonly { value: string; name: L10n }[] = [
  { value: '#ffd6dc', name: { pt: 'Rosa', en: 'Pink' } },
  { value: '#ffe0c2', name: { pt: 'Pêssego', en: 'Peach' } },
  { value: '#fff0b3', name: { pt: 'Amarelo', en: 'Yellow' } },
  { value: '#d2f4e1', name: { pt: 'Menta', en: 'Mint' } },
  { value: '#cdeafe', name: { pt: 'Céu', en: 'Sky' } },
  { value: '#dcd7ff', name: { pt: 'Lavanda', en: 'Lavender' } },
  { value: '#f4d8fb', name: { pt: 'Lilás', en: 'Lilac' } },
  { value: '#e7e1d6', name: { pt: 'Areia', en: 'Sand' } },
];

export const DEFAULT_EMOJI = '📺';
export const DEFAULT_COLOR = '#cdeafe';

const CHANNEL_ID = /^u-[a-z0-9]{4,16}$/;

// ---------- small validators ----------

/**
 * Control characters, bidi overrides and invisible characters are removed from untrusted text (they can be used to
 * spoof names); the zero-width joiner and the emoji variation selector are kept so emoji sequences survive.
 */
const UNSAFE_RANGES: readonly [number, number][] = [
  [0x00, 0x1f], // C0 controls (tabs and newlines too: names are single-line)
  [0x7f, 0x9f], // DEL and C1 controls
  [0xad, 0xad], // soft hyphen
  [0x61c, 0x61c], // Arabic letter mark
  [0x180e, 0x180e], // Mongolian vowel separator
  [0x200b, 0x200b], // zero-width space
  [0x200e, 0x200f], // left-to-right / right-to-left marks
  [0x2028, 0x202e], // line/paragraph separators, bidi embeddings and overrides
  [0x2060, 0x2064], // word joiner and invisible operators
  [0x2066, 0x206f], // bidi isolates and deprecated format characters
  [0xfeff, 0xfeff], // byte order mark
  [0xfff9, 0xfffb], // interlinear annotations
];

/** Character class built from code points, so no invisible character ever sits in this source file. */
function charClass(ranges: readonly [number, number][]): string {
  return `[${ranges.map(([a, b]) => `${String.fromCodePoint(a)}-${String.fromCodePoint(b)}`).join('')}]`;
}

const UNSAFE_CHARS = new RegExp(charClass(UNSAFE_RANGES), 'g');

/** Untrusted text → clean single-line string of at most `max` characters (code points). */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const s = value.normalize('NFC').replace(UNSAFE_CHARS, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('').trimEnd() : s;
}

const EMOJI_CHARS = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\p{Emoji_Component})+$/u;
const EMOJI_BASE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

/** A single emoji (sequence) or null. */
export function cleanEmoji(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s || s.length > 16 || Array.from(s).length > 8) return null;
  return EMOJI_CHARS.test(s) && EMOJI_BASE.test(s) ? s : null;
}

/** Only palette colors are accepted (they are used as backgrounds behind text). */
export function cleanColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return COLORS.some((c) => c.value === v) ? v : null;
}

export function cleanLang(value: unknown): ChannelLang | null {
  return value === 'pt' || value === 'en' || value === 'multi' ? value : null;
}

export function isChannelId(value: unknown): value is string {
  return typeof value === 'string' && CHANNEL_ID.test(value);
}

function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** A timestamp that is not older than `maxAge` (and not absurdly in the future). */
function freshStamp(value: unknown, now: number, maxAge: number): number | undefined {
  const at = finiteNumber(value);
  if (at === undefined || at > now + DAY) return undefined;
  return now - at <= maxAge ? at : undefined;
}

function cleanDuration(value: unknown): number | undefined {
  const d = finiteNumber(value);
  return d !== undefined && d >= 1 && d <= MAX_DURATION ? Math.round(d) : undefined;
}

// ---------- ids, keys, numbers ----------

export function sourceKey(type: UserSource['type'], id: string): SourceKey {
  return `${type === 'playlist' ? 'p' : 'v'}:${id}`;
}

export function parseSourceKey(key: string): { type: UserSource['type']; id: string } | null {
  const m = /^([pv]):(.+)$/.exec(key);
  if (!m) return null;
  const type = m[1] === 'p' ? 'playlist' : 'video';
  const id = m[2] as string;
  return (type === 'playlist' ? isPlaylistId(id) : isVideoId(id)) ? { type, id } : null;
}

/** Random `u-xxxxxxxx` id (crypto when available). */
export function newChannelId(random: () => number = Math.random): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(8);
  if (random === Math.random && typeof crypto !== 'undefined' && 'getRandomValues' in crypto) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256);
  }
  return `u-${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')}`;
}

/** User channels are numbered like the curated blocks (101, 201…): 901, 902… */
export const FIRST_USER_NUMBER = 901;

/** First free channel number from `base` (901) up. */
export function nextFreeNumber(taken: Iterable<number>, base = FIRST_USER_NUMBER): number {
  const used = new Set(taken);
  let n = base;
  while (used.has(n)) n++;
  return n;
}

export function programId(channelId: string, slot: ProgramSlot): string {
  return `u_${channelId}_${slot}`;
}

export function emptyPrograms(): UserProgram[] {
  return PROGRAM_SLOTS.map((slot) => ({ slot, title: '', sources: [] }));
}

export function periodOf(key: PeriodKey): Period {
  return PERIODS.find((p) => p.key === key) as Period;
}

// ---------- validation of stored data ----------

/**
 * Keep only consistent data: sources referenced by at least one video, videos whose source exists, programs in
 * the fixed slot order referencing existing sources. Returns a new object.
 */
export function normalizeChannel(ch: UserChannel): UserChannel {
  const sourceByKey = new Map<SourceKey, UserSource>();
  for (const s of ch.sources) {
    const key = sourceKey(s.type, s.id);
    if (!sourceByKey.has(key)) sourceByKey.set(key, s);
  }
  const seenVideos = new Set<string>();
  const videos = ch.videos.filter((v) => {
    if (seenVideos.has(v.id) || !sourceByKey.has(v.src)) return false;
    seenVideos.add(v.id);
    return true;
  });
  const used = new Set(videos.map((v) => v.src));
  const sources = [...sourceByKey.entries()].filter(([key]) => used.has(key)).map(([, s]) => s);
  const programs = PROGRAM_SLOTS.map((slot) => {
    const p = ch.programs.find((x) => x.slot === slot);
    return {
      slot,
      title: p?.title ?? '',
      sources: slot === 'all' ? [] : [...new Set(p?.sources ?? [])].filter((k) => used.has(k)),
    };
  });
  return { ...ch, sources, videos, programs };
}

/**
 * Validate one channel read from localStorage (untrusted: it may be corrupt or edited by hand). YouTube metadata
 * older than 30 days is dropped on the way in. Returns null when the channel cannot be used.
 */
export function sanitizeChannel(raw: unknown, now: number, fallbackTimeZone: string): UserChannel | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isChannelId(r.id)) return null;
  const number = finiteNumber(r.number);
  if (number === undefined || !Number.isInteger(number) || number < 900 || number > 9999) return null;
  const name = cleanText(r.name, LIMITS.name);
  if (!name) return null;

  const sources: UserSource[] = [];
  if (Array.isArray(r.sources)) {
    for (const s of r.sources.slice(0, LIMITS.sources)) {
      if (!s || typeof s !== 'object') continue;
      const src = s as Record<string, unknown>;
      const type = src.type === 'playlist' || src.type === 'video' ? src.type : null;
      if (!type || typeof src.id !== 'string' || !parseSourceKey(sourceKey(type, src.id))) continue;
      const out: UserSource = { type, id: src.id };
      const fetchedAt = freshStamp(src.fetchedAt, now, MAX_DATA_AGE_MS);
      const title = cleanText(src.title, LIMITS.videoTitle);
      if (fetchedAt !== undefined && title) Object.assign(out, { title, fetchedAt });
      sources.push(out);
    }
  }

  const videos: UserVideo[] = [];
  if (Array.isArray(r.videos)) {
    for (const v of r.videos.slice(0, LIMITS.videos)) {
      if (!v || typeof v !== 'object') continue;
      const vid = v as Record<string, unknown>;
      if (!isVideoId(vid.id) || typeof vid.src !== 'string') continue;
      const out: UserVideo = { id: vid.id, src: vid.src };
      const fetchedAt = freshStamp(vid.fetchedAt, now, MAX_DATA_AGE_MS);
      if (fetchedAt !== undefined) {
        out.fetchedAt = fetchedAt;
        const title = cleanText(vid.title, LIMITS.videoTitle);
        const author = cleanText(vid.author, LIMITS.author);
        if (title) out.title = title;
        if (author) out.author = author;
        if (vid.live === true) out.live = true;
      }
      const durationAt = freshStamp(vid.durationAt, now, MAX_DATA_AGE_MS);
      const duration = cleanDuration(vid.duration);
      if (durationAt !== undefined && duration !== undefined) Object.assign(out, { duration, durationAt });
      videos.push(out);
    }
  }

  const programs: UserProgram[] = [];
  if (Array.isArray(r.programs)) {
    for (const p of r.programs) {
      if (!p || typeof p !== 'object') continue;
      const prog = p as Record<string, unknown>;
      const slot = PROGRAM_SLOTS.find((s) => s === prog.slot);
      if (!slot || programs.some((x) => x.slot === slot)) continue;
      const keys = Array.isArray(prog.sources) ? prog.sources.filter((k): k is string => typeof k === 'string') : [];
      programs.push({ slot, title: cleanText(prog.title, LIMITS.programTitle), sources: keys });
    }
  }

  const createdAt = finiteNumber(r.createdAt) ?? now;
  const channel = normalizeChannel({
    id: r.id,
    number,
    name,
    description: cleanText(r.description, LIMITS.description) || undefined,
    emoji: cleanEmoji(r.emoji) ?? DEFAULT_EMOJI,
    color: cleanColor(r.color) ?? DEFAULT_COLOR,
    lang: cleanLang(r.lang) ?? 'pt',
    timezone: isValidTimeZone(r.timezone) ? r.timezone : fallbackTimeZone,
    mode: r.mode === 'periods' ? 'periods' : 'loop',
    sources,
    videos,
    programs,
    createdAt,
    updatedAt: finiteNumber(r.updatedAt) ?? createdAt,
  });
  if (!channel.description) delete channel.description;
  return channel.videos.length ? channel : null;
}

export interface StoredChannels {
  version: typeof STORAGE_VERSION;
  channels: UserChannel[];
}

/** Read the stored file (any shape). Unknown versions and corrupt entries are ignored; ids and numbers are unique. */
export function loadUserChannels(raw: unknown, now: number, fallbackTimeZone: string): UserChannel[] {
  if (!raw || typeof raw !== 'object') return [];
  const file = raw as Record<string, unknown>;
  if (file.version !== STORAGE_VERSION || !Array.isArray(file.channels)) return [];
  const out: UserChannel[] = [];
  const ids = new Set<string>();
  const numbers = new Set<number>();
  for (const item of file.channels.slice(0, LIMITS.channels)) {
    const ch = sanitizeChannel(item, now, fallbackTimeZone);
    if (!ch || ids.has(ch.id)) continue;
    if (numbers.has(ch.number)) ch.number = nextFreeNumber(numbers);
    ids.add(ch.id);
    numbers.add(ch.number);
    out.push(ch);
  }
  return out;
}

export function serializeUserChannels(channels: readonly UserChannel[]): StoredChannels {
  return { version: STORAGE_VERSION, channels: [...channels] };
}

/**
 * Give user channels whose number is taken by a curated channel (or by another user channel) the first free
 * number. Returns the same array when nothing changed.
 */
export function resolveNumberConflicts(
  channels: UserChannel[],
  reserved: Iterable<number>,
  base = FIRST_USER_NUMBER,
): UserChannel[] {
  const taken = new Set(reserved);
  let changed = false;
  const out = channels.map((ch) => {
    if (!taken.has(ch.number)) {
      taken.add(ch.number);
      return ch;
    }
    changed = true;
    const number = nextFreeNumber(taken, base);
    taken.add(number);
    return { ...ch, number };
  });
  return changed ? out : channels;
}

// ---------- conversion to the grade ----------

/** Display metadata known only for the current session (oEmbed titles when there is no Worker). */
export interface SessionMeta {
  title?: string;
  author?: string;
  authorUrl?: string;
}

export interface ConvertOptions {
  meta?: (videoId: string) => SessionMeta | undefined;
  /** Title for a video whose title is not known yet (1-based position in the channel). */
  untitled: (position: number) => string;
}

export interface GradeContent {
  channels: Channel[];
  programs: Record<string, Program>;
}

function toEpisode(v: UserVideo, position: number, opts: ConvertOptions): Episode {
  const meta = opts.meta?.(v.id);
  const episode: Episode = {
    id: v.id,
    title: v.title || meta?.title || opts.untitled(position),
    duration: v.live ? 0 : (v.duration ?? ESTIMATED_DURATION),
  };
  if (v.live) episode.live = true;
  return episode;
}

/** The YouTube creator credited on a program: set only when every known video has the same author. */
function commonCreator(videos: UserVideo[], opts: ConvertOptions): { creator?: string; creatorUrl?: string } {
  let creator: string | undefined;
  let creatorUrl: string | undefined;
  for (const v of videos) {
    const meta = opts.meta?.(v.id);
    const author = v.author || meta?.author;
    if (!author) continue;
    if (creator && creator !== author) return {};
    creator = author;
    creatorUrl ??= meta?.authorUrl;
  }
  return creator ? (creatorUrl ? { creator, creatorUrl } : { creator }) : {};
}

function programSources(ch: UserChannel, keys: Iterable<SourceKey>): ProgramSource[] {
  const wanted = new Set(keys);
  return ch.sources.filter((s) => wanted.has(sourceKey(s.type, s.id))).map((s) => ({ type: s.type, id: s.id }));
}

/** Channel name shown in the guide: the emoji works as the channel "logo". */
export function displayName(ch: Pick<UserChannel, 'emoji' | 'name'>): string {
  return ch.emoji ? `${ch.emoji} ${ch.name}` : ch.name;
}

/** Convert the viewer's channels to grade channels/programs (category 'mine', `user: true`). */
export function toGradeContent(channels: readonly UserChannel[], opts: ConvertOptions): GradeContent {
  const out: GradeContent = { channels: [], programs: {} };
  for (const ch of channels) {
    if (!ch.videos.length) continue;
    const allId = programId(ch.id, 'all');
    const position = new Map(ch.videos.map((v, i) => [v.id, i + 1]));
    const allTitle = ch.programs.find((p) => p.slot === 'all')?.title;
    out.programs[allId] = {
      id: allId,
      title: allTitle || ch.name,
      ...(ch.description ? { description: ch.description } : {}),
      color: ch.color,
      episodes: ch.videos.map((v) => toEpisode(v, position.get(v.id) ?? 1, opts)),
      sources: programSources(ch, ch.sources.map((s) => sourceKey(s.type, s.id))),
      ...commonCreator(ch.videos, opts),
    };

    const schedule: Channel['schedule'] = [];
    if (ch.mode === 'periods') {
      for (const period of PERIODS) {
        const prog = ch.programs.find((p) => p.slot === period.key);
        const keys = new Set(prog?.sources ?? []);
        const videos = ch.videos.filter((v) => keys.has(v.src));
        if (!videos.length) continue; // the fallback ("all") fills this period
        const id = programId(ch.id, period.key);
        out.programs[id] = {
          id,
          title: prog?.title || period.program,
          color: ch.color,
          episodes: videos.map((v) => toEpisode(v, position.get(v.id) ?? 1, opts)),
          sources: programSources(ch, keys),
          ...commonCreator(videos, opts),
        };
        schedule.push({ days: 'daily', start: period.start, end: period.end, program: id });
      }
    } else {
      schedule.push({ days: 'daily', start: '00:00', end: '24:00', program: allId });
    }

    const channel: Channel = {
      id: ch.id,
      number: ch.number,
      name: displayName(ch),
      lang: ch.lang,
      category: 'mine',
      timezone: ch.timezone,
      schedule,
      fallback: allId,
      user: true,
    };
    if (ch.description) channel.description = ch.description;
    out.channels.push(channel);
  }
  return out;
}

// ---------- stats ----------

export interface ChannelStats {
  videos: number;
  /** Sum of the known durations plus the estimate for unknown ones (live videos are not counted). */
  seconds: number;
  /** Some durations are estimated. */
  estimated: boolean;
  live: number;
}

export function videoStats(videos: readonly UserVideo[]): ChannelStats {
  let seconds = 0;
  let estimated = false;
  let live = 0;
  for (const v of videos) {
    if (v.live) {
      live++;
      continue;
    }
    if (v.duration === undefined) estimated = true;
    seconds += v.duration ?? ESTIMATED_DURATION;
  }
  return { videos: videos.length, seconds, estimated, live };
}

// ---------- updates from YouTube / the player ----------

export interface VideoInfo {
  id: string;
  title?: string;
  author?: string;
  duration?: number;
  live?: boolean;
}

/**
 * Apply fresh metadata from the Worker to every channel holding those videos. Returns the same array when nothing
 * changed.
 */
export function applyVideoInfo(
  channels: UserChannel[],
  infos: ReadonlyMap<string, VideoInfo>,
  now: number,
): UserChannel[] {
  let changed = false;
  const out = channels.map((ch) => {
    let touched = false;
    const videos = ch.videos.map((v) => {
      const info = infos.get(v.id);
      if (!info) return v;
      touched = true;
      const next: UserVideo = { id: v.id, src: v.src, fetchedAt: now };
      const title = cleanText(info.title, LIMITS.videoTitle);
      const author = cleanText(info.author, LIMITS.author);
      if (title) next.title = title;
      if (author) next.author = author;
      if (info.live) next.live = true;
      const duration = cleanDuration(info.duration);
      if (duration !== undefined && !info.live) Object.assign(next, { duration, durationAt: now });
      else if (v.duration !== undefined && !info.live) Object.assign(next, { duration: v.duration, durationAt: v.durationAt });
      return next;
    });
    if (!touched) return ch;
    changed = true;
    return { ...ch, videos };
  });
  return changed ? out : channels;
}

export interface LearnResult {
  channels: UserChannel[];
  /** A duration changed: the schedule must be republished (it self-heals). */
  scheduleChanged: boolean;
  /** Something must be persisted (a new duration or a refreshed timestamp). */
  dirty: boolean;
}

/**
 * A duration measured by the player. Unknown (estimated) durations are replaced; known ones are corrected when they
 * differ by more than 2 s (the video was edited) or have their timestamp refreshed once a day, so they don't expire
 * while the video keeps airing.
 */
export function learnDuration(channels: UserChannel[], videoId: string, seconds: number, now: number): LearnResult {
  const duration = cleanDuration(seconds);
  if (duration === undefined) return { channels, scheduleChanged: false, dirty: false };
  let scheduleChanged = false;
  let dirty = false;
  const out = channels.map((ch) => {
    let touched = false;
    const videos = ch.videos.map((v) => {
      if (v.id !== videoId || v.live) return v;
      if (v.duration === undefined || Math.abs(v.duration - duration) > 2) {
        touched = scheduleChanged = dirty = true;
        return { ...v, duration, durationAt: now };
      }
      if (v.durationAt === undefined || now - v.durationAt > DAY) {
        touched = dirty = true;
        return { ...v, durationAt: now };
      }
      return v;
    });
    return touched ? { ...ch, videos } : ch;
  });
  return { channels: dirty ? out : channels, scheduleChanged, dirty };
}

/** Ids whose YouTube metadata should be re-resolved through the Worker (missing or older than 7 days). */
export function staleVideoIds(channels: readonly UserChannel[], now: number, after = REFRESH_AFTER_MS): string[] {
  const ids = new Set<string>();
  for (const ch of channels) {
    for (const v of ch.videos) if (v.fetchedAt === undefined || now - v.fetchedAt > after) ids.add(v.id);
  }
  return [...ids];
}

/** A YouTube data timestamp that may no longer be used: missing, older than 30 days or absurdly in the future. */
function expired(at: number | undefined, now: number): boolean {
  return freshStamp(at, now, MAX_DATA_AGE_MS) === undefined;
}

/**
 * Drop the YouTube metadata older than 30 days from channels already in memory, with the same rules `sanitizeChannel`
 * applies on load: titles, authors and live flags go with their `fetchedAt`, durations with their `durationAt`,
 * playlist titles with theirs. A TV can keep the app open for weeks while the Worker is unreachable (nothing gets
 * refreshed then), so this runs on every refresh tick too. Returns the same array when nothing expired.
 */
export function expireMetadata(channels: UserChannel[], now: number): UserChannel[] {
  let changed = false;
  const out = channels.map((ch) => {
    let touched = false;
    const sources = ch.sources.map((s) => {
      if ((s.title === undefined && s.fetchedAt === undefined) || !expired(s.fetchedAt, now)) return s;
      touched = true;
      return { type: s.type, id: s.id };
    });
    const videos = ch.videos.map((v) => {
      const hasMeta = v.title !== undefined || v.author !== undefined || v.live !== undefined || v.fetchedAt !== undefined;
      const dropMeta = hasMeta && expired(v.fetchedAt, now);
      const dropDuration = (v.duration !== undefined || v.durationAt !== undefined) && expired(v.durationAt, now);
      if (!dropMeta && !dropDuration) return v;
      touched = true;
      const next: UserVideo = { ...v };
      if (dropMeta) {
        delete next.title;
        delete next.author;
        delete next.live;
        delete next.fetchedAt;
      }
      if (dropDuration) {
        delete next.duration;
        delete next.durationAt;
      }
      return next;
    });
    if (!touched) return ch;
    changed = true;
    return { ...ch, sources, videos };
  });
  return changed ? out : channels;
}

// ---------- learned-durations cache ----------

/** videoId → { d: seconds, at: epoch ms } */
export type DurationCache = Record<string, { d: number; at: number }>;
const DURATION_CACHE_MAX = 3000;

/** Drop the cached durations older than 30 days (see `expireMetadata`). Returns the same object when none expired. */
export function expireDurationCache(cache: DurationCache, now: number): DurationCache {
  const ids = Object.keys(cache).filter((id) => expired(cache[id]?.at, now));
  if (!ids.length) return cache;
  const next: DurationCache = { ...cache };
  for (const id of ids) delete next[id];
  return next;
}

export function sanitizeDurationCache(raw: unknown, now: number): DurationCache {
  const out: DurationCache = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!isVideoId(id) || !entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const d = cleanDuration(e.d);
    const at = freshStamp(e.at, now, MAX_DATA_AGE_MS);
    if (d !== undefined && at !== undefined) out[id] = { d, at };
  }
  return out;
}

/** Remember a duration (keeps the newest entries when the cache is full). Returns a new object. */
export function rememberDuration(cache: DurationCache, videoId: string, seconds: number, now: number): DurationCache {
  const d = cleanDuration(seconds);
  if (d === undefined || !isVideoId(videoId)) return cache;
  const next: DurationCache = { ...cache, [videoId]: { d, at: now } };
  const ids = Object.keys(next);
  if (ids.length > DURATION_CACHE_MAX) {
    ids
      .sort((a, b) => (next[a]?.at ?? 0) - (next[b]?.at ?? 0))
      .slice(0, ids.length - DURATION_CACHE_MAX)
      .forEach((id) => delete next[id]);
  }
  return next;
}

// ---------- copies ----------

/** A copy of a channel under a new id/number/name, without the YouTube metadata timestamps changing. */
export function duplicateChannel(
  ch: UserChannel,
  init: { id: string; number: number; name: string; now: number },
): UserChannel {
  const copy = structuredClone(ch);
  return { ...copy, id: init.id, number: init.number, name: cleanText(init.name, LIMITS.name), createdAt: init.now, updatedAt: init.now };
}
