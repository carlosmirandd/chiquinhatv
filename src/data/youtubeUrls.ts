/**
 * Parsing of the YouTube links a viewer pastes into the channel builder (or shares to the app through the
 * Web Share Target).
 *
 * Only validated ids leave this module. Every URL the app uses afterwards (watch page, thumbnail, oEmbed) is
 * rebuilt from an id, so a pasted or shared link can never point the app at another host.
 */
import { parsePlaylistId } from '../player/youtube';

/** A YouTube video id: exactly 11 url-safe base64 characters. */
export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
/** A YouTube playlist id (PL…, UU…, OLAK5uy_…, FL…): 10 to 64 url-safe characters. */
export const PLAYLIST_ID = /^[A-Za-z0-9_-]{10,64}$/;

const HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

export type YouTubeInput =
  /** A single video (watch, youtu.be, embed, live). */
  | { kind: 'video'; id: string }
  /** A playlist; `videoId` is set when the link was a video opened inside the playlist (watch?v=…&list=…). */
  | { kind: 'playlist'; id: string; videoId?: string }
  /** YouTube Shorts are vertical and very short: not supported on a TV-like channel. */
  | { kind: 'short' }
  /** A channel page (@handle, /channel/…): not supported, a playlist or videos must be pasted instead. */
  | { kind: 'channel' }
  | { kind: 'invalid' };

export function isVideoId(value: unknown): value is string {
  return typeof value === 'string' && VIDEO_ID.test(value);
}

export function isPlaylistId(value: unknown): value is string {
  return typeof value === 'string' && PLAYLIST_ID.test(value);
}

/**
 * Personal, temporary or auto-generated lists that no API can read: Mixes (RD…), Watch later (WL), Liked videos
 * (LL…), UL… lists and the temporary watch queue (TL…, e.g. TLPQ…/TLGG… when a video is shared from the queue).
 * The Worker answers 400 or 404 for all of them. A link carrying one of them is imported as its single video, when
 * it has one.
 */
const UNREADABLE_LIST = /^(?:RD|UL|LL|TL)/;

function isUnreadableList(id: string): boolean {
  return id === 'WL' || UNREADABLE_LIST.test(id);
}

const URL_LIKE = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:youtube(?:-nocookie)?\.com|youtu\.be)(?:[/?#]|$)/i;

function toUrl(value: string): URL | null {
  if (!URL_LIKE.test(value)) return null;
  try {
    return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
}

/** True when a token looks like a YouTube link (used to pick links out of free text). */
export function looksLikeYouTubeUrl(token: string): boolean {
  return URL_LIKE.test(token.trim());
}

/** Classify one pasted line: a YouTube URL in any of its forms, or a raw video/playlist id. */
export function parseYouTubeInput(raw: string): YouTubeInput {
  // Links copied from chats often come wrapped in <…>, quotes or followed by punctuation.
  const s = raw.trim().replace(/^[<("'[]+/, '').replace(/[>)"'\].,;!]+$/, '');
  if (!s) return { kind: 'invalid' };

  if (VIDEO_ID.test(s)) return { kind: 'video', id: s };
  if (!/[/?#.]/.test(s)) {
    // A raw playlist id with a well-known prefix (PL…, UU…, OL…, FL…).
    const list = parsePlaylistId(s);
    if (list === s && !isUnreadableList(list)) return { kind: 'playlist', id: list };
    return { kind: 'invalid' };
  }

  const url = toUrl(s);
  if (!url || !HOSTS.has(url.hostname.toLowerCase())) return { kind: 'invalid' };
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname;

  if (/^\/shorts\//i.test(path)) return { kind: 'short' };
  if (/^\/(?:@|channel\/|c\/|user\/)/i.test(path)) return { kind: 'channel' };

  let videoId: string | undefined;
  if (host === 'youtu.be') videoId = path.slice(1).split('/')[0];
  else if (/^\/watch\/?$/i.test(path)) videoId = url.searchParams.get('v') ?? undefined;
  else videoId = /^\/(?:embed|live|v|e)\/([^/]+)/i.exec(path)?.[1];
  // "/embed/videoseries?list=…" is an embedded playlist, not a video that happens to have an 11-letter id.
  if (videoId !== undefined && (!VIDEO_ID.test(videoId) || videoId === 'videoseries')) videoId = undefined;

  const list = url.searchParams.get('list');
  if (list && PLAYLIST_ID.test(list) && !isUnreadableList(list)) {
    return videoId ? { kind: 'playlist', id: list, videoId } : { kind: 'playlist', id: list };
  }
  if (videoId) return { kind: 'video', id: videoId };
  return { kind: 'invalid' };
}

export interface PastedLine {
  /** The text the viewer typed for this entry (kept so failed lines can be put back in the text box). */
  raw: string;
  parsed: YouTubeInput;
}

/**
 * Split the text of the "paste links" box into entries. A line holding a single token is parsed as a link or a raw
 * id; in longer lines (e.g. "look at this: https://youtu.be/…") only the tokens that look like links are taken,
 * so ordinary 11-letter words are never mistaken for video ids.
 */
export function splitPastedText(text: string, maxEntries = 400): PastedLine[] {
  const out: PastedLine[] = [];
  for (const line of text.split(/\r?\n/)) {
    const tokens = line.trim().split(/[\s,;]+/).filter(Boolean);
    if (!tokens.length) continue;
    if (tokens.length === 1) {
      const raw = tokens[0] as string;
      out.push({ raw, parsed: parseYouTubeInput(raw) });
    } else {
      const links = tokens.filter(looksLikeYouTubeUrl);
      if (!links.length) out.push({ raw: line.trim(), parsed: { kind: 'invalid' } });
      for (const raw of links) out.push({ raw, parsed: parseYouTubeInput(raw) });
    }
    if (out.length >= maxEntries) break;
  }
  return out.slice(0, maxEntries);
}

/**
 * YouTube links found in free text (Web Share Target "text"/"url" fields): only real links, never bare ids.
 * Returns canonical URLs, de-duplicated, in order.
 */
export function findYouTubeLinks(...texts: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const token of text.split(/\s+/)) {
      if (!looksLikeYouTubeUrl(token)) continue;
      const parsed = parseYouTubeInput(token);
      const url =
        parsed.kind === 'video' ? watchUrl(parsed.id) : parsed.kind === 'playlist' ? playlistUrl(parsed.id) : null;
      if (url) seen.add(url);
    }
  }
  return [...seen];
}

/** Watch page of a video, optionally at a given second. */
export function watchUrl(videoId: string, seconds?: number): string {
  const t = seconds && seconds > 0 ? `&t=${Math.floor(seconds)}s` : '';
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}${t}`;
}

export function playlistUrl(playlistId: string): string {
  return `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`;
}

/** The 16:9 320×180 thumbnail (shown at its own ratio, never cropped or filtered). */
export function thumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`;
}

/** Public oEmbed endpoint (title + author of a video, no API key; answers 401/403/404 for videos that can't be embedded). */
export function oembedUrl(videoId: string): string {
  return `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl(videoId))}`;
}

/** Only links to YouTube itself are kept from untrusted metadata (e.g. the author URL returned by oEmbed). */
export function safeYouTubeUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !HOSTS.has(url.hostname.toLowerCase())) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}
