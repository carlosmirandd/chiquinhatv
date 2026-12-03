/**
 * Display metadata (title, author) of the videos in the viewer's channels when there is no Worker: fetched from
 * YouTube's oEmbed endpoint and kept for the browser session only (sessionStorage), never in the stored channels.
 * This keeps titles out of long-lived storage while avoiding a burst of requests on every reload.
 */
import { cleanText, LIMITS, type SessionMeta } from '../../data/userChannels';
import { isVideoId, safeYouTubeUrl } from '../../data/youtubeUrls';
import { fetchOEmbed, isAbort, mapLimit } from './resolver';

const KEY = 'chiquinhatv:builder:meta';
const MAX_ENTRIES = 1500;

export interface VideoMeta extends SessionMeta {
  /** oEmbed says the video is removed, private or not embeddable. */
  unavailable?: boolean;
}

export type FetchState = 'ok' | 'unavailable' | 'unknown';

function readSession(): Map<string, VideoMeta> {
  const map = new Map<string, VideoMeta>();
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as unknown;
    if (!raw || typeof raw !== 'object') return map;
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!isVideoId(id) || !value || typeof value !== 'object') continue;
      const v = value as Record<string, unknown>;
      const meta: VideoMeta = {};
      const title = cleanText(v.title, LIMITS.videoTitle);
      const author = cleanText(v.author, LIMITS.author);
      const authorUrl = safeYouTubeUrl(v.authorUrl);
      if (title) meta.title = title;
      if (author) meta.author = author;
      if (authorUrl) meta.authorUrl = authorUrl;
      if (v.unavailable === true) meta.unavailable = true;
      if (meta.title || meta.unavailable) map.set(id, meta);
    }
  } catch {}
  return map;
}

export class MetaCache {
  private map = readSession();
  private inflight = new Map<string, Promise<FetchState>>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  get(videoId: string): VideoMeta | undefined {
    return this.map.get(videoId);
  }

  /** True while a title is being fetched. */
  isLoading(videoId: string): boolean {
    return this.inflight.has(videoId);
  }

  set(videoId: string, meta: VideoMeta): void {
    this.map.delete(videoId);
    this.map.set(videoId, meta);
    if (this.map.size > MAX_ENTRIES) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.scheduleSave();
  }

  /** Fetch one video's oEmbed data (de-duplicated while in flight). Rethrows aborts. */
  fetch(videoId: string, signal?: AbortSignal): Promise<FetchState> {
    const known = this.map.get(videoId);
    if (known) return Promise.resolve(known.unavailable ? 'unavailable' : 'ok');
    const pending = this.inflight.get(videoId);
    if (pending) return pending;
    const job = fetchOEmbed(videoId, signal)
      .then((res): FetchState => {
        if (res.status === 'ok') {
          const meta: VideoMeta = { title: res.title };
          if (res.author) meta.author = res.author;
          if (res.authorUrl) meta.authorUrl = res.authorUrl;
          this.set(videoId, meta);
        } else if (res.status === 'unavailable') {
          this.set(videoId, { unavailable: true });
        }
        return res.status;
      })
      .finally(() => this.inflight.delete(videoId));
    this.inflight.set(videoId, job);
    return job;
  }

  /**
   * Fetch the titles still missing for `ids`, a few at a time. `onUpdate` is called as results arrive (callers
   * debounce their re-render). Network problems are ignored: the title simply stays unknown.
   */
  async fetchMissing(ids: readonly string[], onUpdate: () => void, signal?: AbortSignal): Promise<void> {
    const missing = [...new Set(ids)].filter((id) => !this.map.has(id));
    if (!missing.length) return;
    try {
      await mapLimit(
        missing,
        3,
        async (id) => {
          const state = await this.fetch(id, signal).catch((err: unknown) => {
            if (isAbort(err)) throw err;
            return 'unknown' as const;
          });
          if (state !== 'unknown') onUpdate();
        },
        signal,
      );
    } catch (err) {
      if (!isAbort(err)) throw err;
    }
  }

  private scheduleSave(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try {
        sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries(this.map)));
      } catch {}
    }, 400);
  }
}
