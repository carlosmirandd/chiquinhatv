/**
 * Sharing user channels: compact links (`#c=v1.<base64url(deflate-raw(JSON))>`) and JSON export files.
 *
 * What travels (YouTube Developer Policies): ONLY what the viewer typed or chose (name, description, emoji, color,
 * language, schedule shape, program names) plus YouTube ids (sources and videos). Never titles, authors or
 * durations: those are YouTube API data, which may not live forever in a URL or a file. The receiver re-resolves
 * them (Worker, or oEmbed titles + durations healed by the player).
 *
 * Everything decoded here is untrusted input: sizes are capped before and after decompression, strings are
 * sanitized and every id must match the YouTube id formats.
 */
import {
  cleanColor,
  cleanEmoji,
  cleanLang,
  cleanText,
  DEFAULT_COLOR,
  DEFAULT_EMOJI,
  emptyPrograms,
  isChannelId,
  LIMITS,
  normalizeChannel,
  parseSourceKey,
  PROGRAM_SLOTS,
  sourceKey,
  type ChannelLang,
  type DurationCache,
  type ProgramSlot,
  type ScheduleMode,
  type SourceKey,
  type UserChannel,
} from './userChannels';
import { isVideoId } from './youtubeUrls';

/** Longest share URL we hand out; bigger channels are exported as a file instead. */
export const MAX_SHARE_URL = 8000;
/** Longest token accepted when decoding (a little above what we generate, for links from other builds). */
const MAX_TOKEN = 16_000;
/** Largest decompressed JSON accepted (guards against "zip bombs"). */
const MAX_JSON_BYTES = 256 * 1024;
/** Largest import file. */
export const MAX_FILE_BYTES = 1024 * 1024;

export const EXPORT_FORMAT = 'chiquinhatv/channels';

export type ShareErrorCode = 'format' | 'too-big' | 'corrupt' | 'invalid' | 'empty';

export class ShareError extends Error {
  constructor(readonly code: ShareErrorCode) {
    super(`share: ${code}`);
    this.name = 'ShareError';
  }
}

/** A shared channel after validation: user text, schedule shape and ids only. */
export interface SharedChannel {
  /** The sender's channel id: keeps both copies in sync (same rotation) and lets the receiver spot duplicates. */
  id?: string;
  name: string;
  description?: string;
  emoji: string;
  color: string;
  lang: ChannelLang;
  mode: ScheduleMode;
  sources: { type: 'playlist' | 'video'; id: string }[];
  videos: { id: string; src: SourceKey }[];
  programs: { slot: ProgramSlot; title: string; sources: SourceKey[] }[];
}

/**
 * Wire format (short keys keep links small):
 * i: channel id · n: name · d: description · e: emoji · c: color · l: language · m: 'l' loop | 'p' periods ·
 * s: source keys ("p:<playlist>" | "v:<video>") · v: [videoId, source index][] in airing order ·
 * p: programs [{ k: slot, t?: typed name, s?: source indices }]
 */
export interface WireChannel {
  i?: string;
  n: string;
  d?: string;
  e?: string;
  c?: string;
  l?: string;
  m?: 'l' | 'p';
  s: string[];
  v: [string, number][];
  p?: { k: string; t?: string; s?: number[] }[];
}

// ---------- model ↔ wire ----------

/** Strip a stored channel down to what may be shared. */
export function toShared(ch: UserChannel | SharedChannel): SharedChannel {
  const out: SharedChannel = {
    name: ch.name,
    emoji: ch.emoji,
    color: ch.color,
    lang: ch.lang,
    mode: ch.mode,
    sources: ch.sources.map((s) => ({ type: s.type, id: s.id })),
    videos: ch.videos.map((v) => ({ id: v.id, src: v.src })),
    programs: ch.programs.map((p) => ({ slot: p.slot, title: p.title, sources: [...p.sources] })),
  };
  if (ch.id && isChannelId(ch.id)) out.id = ch.id;
  if (ch.description) out.description = ch.description;
  return out;
}

export function toWire(ch: SharedChannel): WireChannel {
  const keys = ch.sources.map((s) => sourceKey(s.type, s.id));
  const index = new Map(keys.map((k, i) => [k, i]));
  const wire: WireChannel = {
    n: ch.name,
    e: ch.emoji,
    c: ch.color,
    l: ch.lang,
    m: ch.mode === 'periods' ? 'p' : 'l',
    s: keys,
    v: ch.videos.filter((v) => index.has(v.src)).map((v) => [v.id, index.get(v.src) as number]),
  };
  if (ch.id) wire.i = ch.id;
  if (ch.description) wire.d = ch.description;
  const programs: NonNullable<WireChannel['p']> = [];
  for (const p of ch.programs) {
    // Period assignments only matter in periods mode; the loop program only carries its typed name (fromWire ticks
    // every source in every period of a loop channel, as the wizard does).
    const sources = ch.mode === 'periods' && p.slot !== 'all' ? p.sources.map((k) => index.get(k)).filter((i) => i !== undefined) : [];
    if (!p.title && !sources.length) continue;
    const entry: { k: string; t?: string; s?: number[] } = { k: p.slot };
    if (p.title) entry.t = p.title;
    if (sources.length) entry.s = sources;
    programs.push(entry);
  }
  if (programs.length) wire.p = programs;
  return wire;
}

function fail(code: ShareErrorCode): never {
  throw new ShareError(code);
}

/** Strict validation of a decoded payload (untrusted). Throws ShareError. */
export function fromWire(raw: unknown): SharedChannel {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('invalid');
  const w = raw as Record<string, unknown>;

  const name = cleanText(w.n, LIMITS.name);
  if (!name) fail('invalid');

  if (!Array.isArray(w.s) || w.s.length > LIMITS.sources) fail('invalid');
  const sources: SharedChannel['sources'] = [];
  const keys: SourceKey[] = [];
  for (const item of w.s) {
    const parsed = typeof item === 'string' ? parseSourceKey(item) : null;
    if (!parsed) fail('invalid');
    keys.push(sourceKey(parsed.type, parsed.id));
    sources.push(parsed);
  }

  if (!Array.isArray(w.v) || w.v.length > LIMITS.videos) fail('invalid');
  const videos: SharedChannel['videos'] = [];
  const seen = new Set<string>();
  for (const item of w.v) {
    if (!Array.isArray(item) || item.length !== 2) fail('invalid');
    const [id, idx] = item as unknown[];
    if (!isVideoId(id) || typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= keys.length) fail('invalid');
    if (seen.has(id)) continue;
    seen.add(id);
    videos.push({ id, src: keys[idx] as SourceKey });
  }
  if (!videos.length) fail('empty');

  const programs = emptyPrograms();
  if (w.p !== undefined) {
    if (!Array.isArray(w.p) || w.p.length > PROGRAM_SLOTS.length) fail('invalid');
    const slotsSeen = new Set<string>();
    for (const item of w.p) {
      if (!item || typeof item !== 'object') fail('invalid');
      const p = item as Record<string, unknown>;
      const slot = PROGRAM_SLOTS.find((s) => s === p.k);
      if (!slot || slotsSeen.has(slot)) fail('invalid');
      slotsSeen.add(slot);
      const target = programs.find((x) => x.slot === slot);
      if (!target) continue;
      target.title = cleanText(p.t, LIMITS.programTitle);
      if (p.s !== undefined) {
        if (!Array.isArray(p.s) || p.s.length > keys.length) fail('invalid');
        for (const idx of p.s) {
          if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= keys.length) fail('invalid');
          const key = keys[idx] as SourceKey;
          if (slot !== 'all' && !target.sources.includes(key)) target.sources.push(key);
        }
      }
    }
  }

  const mode: ScheduleMode = w.m === 'p' ? 'periods' : 'loop';
  // Loop links carry no period ticks (see toWire). A loop channel built here has every source ticked in every period,
  // so that switching it to periods later airs everything everywhere: rebuild that, unless the payload has ticks.
  if (mode === 'loop' && programs.every((p) => !p.sources.length)) {
    for (const p of programs) if (p.slot !== 'all') p.sources = [...keys];
  }

  // Drop sources no video refers to and assignments to them (same rules as stored channels).
  const normalized = normalizeChannel({
    id: 'u-shared',
    number: 900,
    name,
    emoji: DEFAULT_EMOJI,
    color: DEFAULT_COLOR,
    lang: 'pt',
    timezone: 'UTC',
    mode: 'loop',
    sources,
    videos,
    programs,
    createdAt: 0,
    updatedAt: 0,
  });

  const shared: SharedChannel = {
    name,
    emoji: cleanEmoji(w.e) ?? DEFAULT_EMOJI,
    color: cleanColor(w.c) ?? DEFAULT_COLOR,
    lang: cleanLang(w.l) ?? 'pt',
    mode,
    sources: normalized.sources.map((s) => ({ type: s.type, id: s.id })),
    videos: normalized.videos.map((v) => ({ id: v.id, src: v.src })),
    programs: normalized.programs.map((p) => ({ slot: p.slot, title: p.title, sources: p.sources })),
  };
  if (isChannelId(w.i)) shared.id = w.i;
  const description = cleanText(w.d, LIMITS.description);
  if (description) shared.description = description;
  return shared;
}

// ---------- bytes ----------

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) fail('corrupt');
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(b64);
  } catch {
    fail('corrupt');
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** True when the browser can deflate-raw (all evergreen browsers; Safari ≥ 16.4). */
export function canCompress(): boolean {
  if (typeof CompressionStream !== 'function' || typeof DecompressionStream !== 'function') return false;
  try {
    new CompressionStream('deflate-raw');
    return true;
  } catch {
    return false;
  }
}

async function readAll(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      fail('too-big');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** A one-chunk stream (typed as BufferSource: what CompressionStream/DecompressionStream accept). */
function streamOf(bytes: Uint8Array): ReadableStream<BufferSource> {
  return new ReadableStream<BufferSource>({
    start(controller) {
      // Our byte arrays always come from TextEncoder / new Uint8Array (never a SharedArrayBuffer).
      controller.enqueue(bytes as Uint8Array<ArrayBuffer>);
      controller.close();
    },
  });
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  return readAll(streamOf(bytes).pipeThrough(new CompressionStream('deflate-raw')), Number.MAX_SAFE_INTEGER);
}

async function inflateRaw(bytes: Uint8Array, limit: number): Promise<Uint8Array> {
  try {
    return await readAll(streamOf(bytes).pipeThrough(new DecompressionStream('deflate-raw')), limit);
  } catch (err) {
    if (err instanceof ShareError) throw err;
    fail('corrupt');
  }
}

// ---------- tokens and links ----------

/**
 * Encode a channel as a share token: "v1.<base64url(deflate-raw(JSON))>", or "v0.<base64url(JSON)>" when the
 * browser has no CompressionStream.
 */
export async function encodeShare(ch: UserChannel | SharedChannel, opts: { compress?: boolean } = {}): Promise<string> {
  const json = encoder.encode(JSON.stringify(toWire(toShared(ch))));
  const compress = opts.compress ?? canCompress();
  return compress ? `v1.${toBase64Url(await deflateRaw(json))}` : `v0.${toBase64Url(json)}`;
}

/** Decode and validate a share token (untrusted). Throws ShareError. */
export async function decodeShare(token: string): Promise<SharedChannel> {
  const value = token.trim();
  if (value.length > MAX_TOKEN) fail('too-big');
  const m = /^v([01])\.([A-Za-z0-9_-]+)$/.exec(value);
  if (!m) fail('format');
  const bytes = fromBase64Url(m[2] as string);
  let json: Uint8Array;
  if (m[1] === '1') {
    if (typeof DecompressionStream !== 'function') fail('format');
    json = await inflateRaw(bytes, MAX_JSON_BYTES);
  } else {
    if (bytes.byteLength > MAX_JSON_BYTES) fail('too-big');
    json = bytes;
  }
  let data: unknown;
  try {
    data = JSON.parse(decoder.decode(json));
  } catch {
    fail('corrupt');
  }
  return fromWire(data);
}

/** The token in a location hash like "#c=v1.…" (null when the hash is not a shared channel). */
export function readShareHash(hash: string): string | null {
  const m = /^#c=([^&]+)/.exec(hash);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1] as string);
  } catch {
    return null;
  }
}

/** Full link for a token, from the app root URL (e.g. https://user.github.io/chiquinhatv/). */
export function shareLink(token: string, appRoot: string): string {
  return `${appRoot.replace(/#.*$/, '')}#c=${token}`;
}

// ---------- JSON files ----------

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  version: 1;
  exportedAt: string;
  channels: WireChannel[];
}

export function buildExportFile(channels: readonly (UserChannel | SharedChannel)[], now: number): ExportFile {
  return {
    format: EXPORT_FORMAT,
    version: 1,
    exportedAt: new Date(now).toISOString(),
    channels: channels.map((ch) => toWire(toShared(ch))),
  };
}

/** Parse an export file (untrusted). Throws ShareError. */
export function parseExportFile(text: string): SharedChannel[] {
  if (text.length > MAX_FILE_BYTES) fail('too-big');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    fail('format');
  }
  if (!data || typeof data !== 'object') fail('format');
  const file = data as Record<string, unknown>;
  if (file.format !== EXPORT_FORMAT) fail('format');
  if (file.version !== 1 || !Array.isArray(file.channels)) fail('invalid');
  if (!file.channels.length) fail('empty');
  if (file.channels.length > LIMITS.channels) fail('too-big');
  return file.channels.map((c) => fromWire(c));
}

// ---------- shared → stored ----------

/**
 * Build a stored channel from a shared one. Durations already measured on this device (learned-durations cache)
 * are reused; everything else stays unknown until the Worker or the player fills it in.
 */
export function sharedToUserChannel(
  shared: SharedChannel,
  init: { id: string; number: number; timezone: string; now: number; durations?: DurationCache },
): UserChannel {
  return normalizeChannel({
    id: init.id,
    number: init.number,
    name: shared.name,
    ...(shared.description ? { description: shared.description } : {}),
    emoji: shared.emoji,
    color: shared.color,
    lang: shared.lang,
    timezone: init.timezone,
    mode: shared.mode,
    sources: shared.sources.map((s) => ({ type: s.type, id: s.id })),
    videos: shared.videos.map((v) => {
      const known = init.durations?.[v.id];
      return known ? { id: v.id, src: v.src, duration: known.d, durationAt: known.at } : { id: v.id, src: v.src };
    }),
    programs: PROGRAM_SLOTS.map((slot) => {
      const p = shared.programs.find((x) => x.slot === slot);
      return { slot, title: p?.title ?? '', sources: slot === 'all' ? [] : [...(p?.sources ?? [])] };
    }),
    createdAt: init.now,
    updatedAt: init.now,
  });
}
