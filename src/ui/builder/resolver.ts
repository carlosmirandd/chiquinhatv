/**
 * Network side of the builder: the project's Cloudflare Worker (playlists, titles and durations through the YouTube
 * Data API, whose key never reaches the browser) and YouTube's public oEmbed endpoint (titles only) when there is no
 * Worker. Every response is validated: it is data from the network.
 */
import { CONFIG } from '../../config';
import { cleanText, LIMITS, MAX_DURATION } from '../../data/userChannels';
import { isPlaylistId, isVideoId, oembedUrl, playlistUrl, safeYouTubeUrl } from '../../data/youtubeUrls';

export interface RemoteVideo {
  id: string;
  title: string;
  author?: string;
  /** Seconds. */
  duration?: number;
  live?: boolean;
  /** Playable in an embed (public, embeddable, not region-blocked for the Worker). */
  ok: boolean;
}

export interface RemotePlaylist {
  id: string;
  title: string;
  author?: string;
  videos: RemoteVideo[];
}

export type ResolverErrorCode = 'not-found' | 'private' | 'quota' | 'network' | 'service';

export class ResolverError extends Error {
  constructor(readonly code: ResolverErrorCode) {
    super(`resolver: ${code}`);
    this.name = 'ResolverError';
  }
}

export function hasWorker(): boolean {
  return !!CONFIG.workerUrl;
}

/** Where the Worker setup is explained (shown when a playlist is pasted without a Worker). */
export const WORKER_DOCS_URL = `${CONFIG.repoUrl}/blob/main/docs/SETUP.md#4-cloudflare-worker`;

const TIMEOUT_MS = 15_000;
const VIDEOS_PER_REQUEST = 50;

export function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/** fetch + timeout + caller cancellation; never sends cookies. */
async function request(url: string, signal?: AbortSignal, timeout = TIMEOUT_MS): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  const forward = () => ctrl.abort();
  signal?.addEventListener('abort', forward, { once: true });
  try {
    return await fetch(url, { signal: ctrl.signal, credentials: 'omit', headers: { accept: 'application/json' } });
  } catch {
    // Timeout or network failure; the caller's own cancellation is reported as an abort.
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    throw new ResolverError('network');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    throw new ResolverError('service');
  }
}

/**
 * Worker status → message. 429 = rate-limited and 503 = YouTube quota exceeded (`quota-exceeded`): "try again
 * later"; 501 = the Worker has no YouTube key (`youtube-not-configured`) and other 5xx: "service".
 */
export function errorFor(status: number): ResolverError {
  if (status === 404) return new ResolverError('not-found');
  if (status === 403 || status === 401) return new ResolverError('private');
  if (status === 429 || status === 503) return new ResolverError('quota');
  return new ResolverError(status >= 400 && status < 500 ? 'not-found' : 'service');
}

function parseVideo(raw: unknown): RemoteVideo | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  if (!isVideoId(v.id)) return null;
  const out: RemoteVideo = { id: v.id, title: cleanText(v.title, LIMITS.videoTitle), ok: v.ok === true };
  const author = cleanText(v.channelTitle, LIMITS.author);
  if (author) out.author = author;
  if (v.live === true) out.live = true;
  const d = typeof v.duration === 'number' && Number.isFinite(v.duration) ? Math.round(v.duration) : 0;
  if (d >= 1 && d <= MAX_DURATION) out.duration = d;
  return out;
}

/** GET /resolve for a playlist: its title and (up to 200) videos with titles and durations. */
export async function workerPlaylist(playlistId: string, signal?: AbortSignal): Promise<RemotePlaylist> {
  if (!hasWorker() || !isPlaylistId(playlistId)) throw new ResolverError('service');
  const res = await request(`${CONFIG.workerUrl}/resolve?url=${encodeURIComponent(playlistUrl(playlistId))}`, signal);
  if (!res.ok) throw errorFor(res.status);
  const data = (await readJson(res)) as Record<string, unknown> | null;
  if (!data || typeof data !== 'object' || !Array.isArray(data.videos)) throw new ResolverError('service');
  const videos: RemoteVideo[] = [];
  const seen = new Set<string>();
  for (const item of data.videos.slice(0, LIMITS.videos)) {
    const v = parseVideo(item);
    if (v && !seen.has(v.id)) {
      seen.add(v.id);
      videos.push(v);
    }
  }
  const out: RemotePlaylist = { id: playlistId, title: cleanText(data.title, LIMITS.videoTitle), videos };
  const author = cleanText(data.channelTitle, LIMITS.author);
  if (author) out.author = author;
  return out;
}

/** GET /videos in chunks of 50. Ids missing from the answer do not exist (anymore). */
export async function workerVideos(ids: readonly string[], signal?: AbortSignal): Promise<Map<string, RemoteVideo>> {
  if (!hasWorker()) throw new ResolverError('service');
  const out = new Map<string, RemoteVideo>();
  const valid = [...new Set(ids.filter(isVideoId))];
  for (let i = 0; i < valid.length; i += VIDEOS_PER_REQUEST) {
    const chunk = valid.slice(i, i + VIDEOS_PER_REQUEST);
    const res = await request(`${CONFIG.workerUrl}/videos?ids=${chunk.join(',')}`, signal);
    if (!res.ok) throw errorFor(res.status);
    const data = (await readJson(res)) as Record<string, unknown> | null;
    if (!data || typeof data !== 'object' || !Array.isArray(data.videos)) throw new ResolverError('service');
    for (const item of data.videos) {
      const v = parseVideo(item);
      if (v && chunk.includes(v.id)) out.set(v.id, v);
    }
  }
  return out;
}

export type OEmbedResult =
  | { status: 'ok'; title: string; author?: string; authorUrl?: string }
  /** Removed, private or not embeddable (oEmbed answers 401/403/404 for those). */
  | { status: 'unavailable' }
  /** Could not be checked (offline, blocked). */
  | { status: 'unknown' };

/** Title and author of a video from YouTube's public oEmbed endpoint (no key, no duration). */
export async function fetchOEmbed(videoId: string, signal?: AbortSignal): Promise<OEmbedResult> {
  if (!isVideoId(videoId)) return { status: 'unavailable' };
  let res: Response;
  try {
    res = await request(oembedUrl(videoId), signal, 10_000);
  } catch (err) {
    if (isAbort(err)) throw err;
    return { status: 'unknown' };
  }
  if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) return { status: 'unavailable' };
  if (!res.ok) return { status: 'unknown' };
  let data: Record<string, unknown>;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    return { status: 'unknown' };
  }
  const title = cleanText(data?.title, LIMITS.videoTitle);
  if (!title) return { status: 'unknown' };
  const out: OEmbedResult = { status: 'ok', title };
  const author = cleanText(data.author_name, LIMITS.author);
  const authorUrl = safeYouTubeUrl(data.author_url);
  if (author) out.author = author;
  if (authorUrl) out.authorUrl = authorUrl;
  return out;
}

/** Run `fn` over `items` with at most `limit` calls in flight, keeping the input order in the result. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const index = next++;
      out[index] = await fn(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
