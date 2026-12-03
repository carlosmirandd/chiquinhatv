/**
 * YouTube rules shared by the Cloudflare Worker (`/resolve`, `/videos`, weekly revalidation) and by
 * `scripts/sync-youtube.ts` (deploy-time metadata), so both always agree on what "available" means.
 *
 * Everything here is runtime-neutral: pure functions plus a tiny YouTube Data API v3 client that receives its
 * `fetch`. The same file runs on Workers, on Node (tsx) and under Vitest. Do not use Workers- or Node-only APIs here.
 *
 * Quota: every `*.list` call costs 1 unit no matter how many parts or ids it returns (default budget: 10,000/day).
 * The client therefore batches 50 ids per `videos.list`, pages playlists 50 items at a time, and asks only for the
 * fields it needs (`fields=`), which keeps payloads small but does not change the cost.
 */

/** Video ids are always 11 chars of base64url. */
export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
/** Playlist ids: PL… (18/34), OLAK5uy_… (albums), UU… (channel uploads), FL/LL/RD… */
export const PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{12,64}$/;
/** Channel ids (`UC` + 22 chars). Their uploads playlist is the same id with the `UU` prefix. */
export const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;
/** Channel handles, e.g. `@LofiGirl` (letters in any script, digits, `.`, `_`, `-`, `·`). */
const HANDLE_RE = /^@[\p{L}\p{N}._·-]{3,30}$/u;
/** Prefixes that identify a bare playlist id. */
const PLAYLIST_PREFIX_RE = /^(?:PL|OLAK5uy_|UU|FL|LL|RD|UL|PU|EL|CL|SP|TL|WL|VLPL|VLOLAK5uy_)/;
/**
 * Auto-generated, personal or temporary lists the Data API cannot read with an API key (mixes, liked, watch later,
 * the watch queue TL…). Same list as src/data/youtubeUrls.ts.
 */
const UNREADABLE_PLAYLIST_RE = /^(?:RD|UL|LL|WL|TL)/;
const YOUTUBE_HOSTS = new Set(['youtube.com', 'music.youtube.com', 'youtube-nocookie.com']);

/** Most items one playlist contributes (4 pages of 50): plenty for a TV program, with a bounded quota cost. */
export const MAX_PLAYLIST_ITEMS = 200;
/** `videos.list` accepts at most 50 ids per call. */
export const MAX_IDS_PER_CALL = 50;

export const isVideoId = (id: string): boolean => VIDEO_ID_RE.test(id);

// ---------------------------------------------------------------------------------------------------------------
// Input parsing (what a viewer pastes into "Criar canal")
// ---------------------------------------------------------------------------------------------------------------

export type YouTubeRef =
  | { kind: 'video'; id: string }
  | { kind: 'playlist'; id: string }
  /** A channel handle; the Worker resolves it to the channel's uploads playlist. */
  | { kind: 'handle'; handle: string };

export type YouTubeInputError =
  | 'empty'
  | 'invalid-url'
  | 'not-youtube'
  /** Shorts are vertical, very short and loop: not TV material. */
  | 'shorts'
  | 'unsupported-url'
  /** Mixes (RD…), liked videos and watch-later lists cannot be read with an API key. */
  | 'unsupported-playlist';

export type ParseResult = { ok: true; ref: YouTubeRef } | { ok: false; error: YouTubeInputError };

const ok = (ref: YouTubeRef): ParseResult => ({ ok: true, ref });
const fail = (error: YouTubeInputError): ParseResult => ({ ok: false, error });

/** `UCxxxx` → `UUxxxx` (the channel's public uploads playlist). */
export function uploadsPlaylistId(channelId: string): string {
  return `UU${channelId.slice(2)}`;
}

function playlistRef(rawId: string): ParseResult {
  // music.youtube.com/browse/VLPL… → PL…
  const id = /^VL(?:PL|OLAK5uy_)/.test(rawId) ? rawId.slice(2) : rawId;
  if (!PLAYLIST_ID_RE.test(id)) return fail('invalid-url');
  if (UNREADABLE_PLAYLIST_RE.test(id)) return fail('unsupported-playlist');
  return ok({ kind: 'playlist', id });
}

/**
 * A watch URL opened from inside a playlist carries both ids. For a TV channel the playlist is the useful unit,
 * so it wins, unless it is an auto-generated mix (RD…) or a personal list the API cannot read.
 */
function videoOrPlaylist(videoId: string, list: string | null): ParseResult {
  if (!VIDEO_ID_RE.test(videoId)) return fail('invalid-url');
  if (list && PLAYLIST_ID_RE.test(list) && !UNREADABLE_PLAYLIST_RE.test(list))
    return ok({ kind: 'playlist', id: list });
  return ok({ kind: 'video', id: videoId });
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Understands everything a person usually copies from YouTube:
 * `youtube.com/watch?v=…` (with or without `&list=`), `youtu.be/…`, `youtube.com/playlist?list=…`,
 * `music.youtube.com/…`, `/embed/…`, `/live/…`, `youtube-nocookie.com/embed/…`, `/channel/UC…`, `/@handle`,
 * and bare video ids, playlist ids, channel ids and handles. `/shorts/…` is rejected on purpose.
 */
export function parseYouTubeInput(input: string): ParseResult {
  const raw = input.trim();
  if (!raw) return fail('empty');
  if (raw.length > 2048) return fail('invalid-url');

  // Bare ids and handles.
  if (VIDEO_ID_RE.test(raw)) return ok({ kind: 'video', id: raw });
  if (CHANNEL_ID_RE.test(raw)) return ok({ kind: 'playlist', id: uploadsPlaylistId(raw) });
  if (HANDLE_RE.test(raw)) return ok({ kind: 'handle', handle: raw });
  if (PLAYLIST_ID_RE.test(raw) && PLAYLIST_PREFIX_RE.test(raw)) return playlistRef(raw);

  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return fail('invalid-url');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return fail('invalid-url');

  const host = url.hostname.toLowerCase().replace(/^(?:www|m)\./, '');
  const segments = url.pathname.split('/').filter(Boolean).map(safeDecode);
  const v = url.searchParams.get('v');
  const list = url.searchParams.get('list');

  if (host === 'youtu.be') {
    const id = segments[0];
    return id ? videoOrPlaylist(id, list) : fail('invalid-url');
  }
  if (!YOUTUBE_HOSTS.has(host)) return fail('not-youtube');

  const [first = '', second = ''] = segments;
  switch (first.toLowerCase()) {
    case '':
    case 'watch':
      if (v) return videoOrPlaylist(v, list);
      return list ? playlistRef(list) : fail('invalid-url');
    case 'playlist':
      return list ? playlistRef(list) : fail('invalid-url');
    case 'shorts':
      return fail('shorts');
    case 'embed':
      if (second === 'videoseries') return list ? playlistRef(list) : fail('invalid-url');
      return videoOrPlaylist(second, list);
    case 'v':
    case 'e':
    case 'live':
      return videoOrPlaylist(second, null);
    case 'channel':
      return CHANNEL_ID_RE.test(second)
        ? ok({ kind: 'playlist', id: uploadsPlaylistId(second) })
        : fail('invalid-url');
    case 'browse':
      return second.startsWith('VL') ? playlistRef(second) : fail('unsupported-url');
    default:
      if (first.startsWith('@'))
        return HANDLE_RE.test(first) ? ok({ kind: 'handle', handle: first }) : fail('invalid-url');
      return fail('unsupported-url');
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Durations and availability rules
// ---------------------------------------------------------------------------------------------------------------

const ISO_DURATION_RE = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:[.,]\d+)?)S)?)?$/;

/**
 * ISO-8601 duration as returned by `contentDetails.duration` (`PT1H2M3S`, `P1DT2H`, `P0D` for live streams) → whole
 * seconds. Returns `null` when the string is not a duration YouTube would send (years/months are never used).
 */
export function parseIsoDuration(iso: string): number | null {
  const s = iso.trim().toUpperCase();
  const m = ISO_DURATION_RE.exec(s);
  if (!m || s === 'P' || s.endsWith('T')) return null;
  const [, w, d, h, min, sec] = m;
  const days = Number(w ?? 0) * 7 + Number(d ?? 0);
  const seconds = Number((sec ?? '0').replace(',', '.'));
  return Math.round(days * 86_400 + Number(h ?? 0) * 3600 + Number(min ?? 0) * 60 + seconds);
}

/** Why a video cannot be part of the schedule. */
export type UnavailableReason =
  /** Not returned by `videos.list`: removed, private or a wrong id. */
  | 'not-found'
  | 'private'
  /** `status.uploadStatus` is not `processed` (deleted, failed, rejected, still uploading). */
  | 'not-processed'
  | 'not-embeddable'
  /** `contentDetails.regionRestriction` blocks the viewers' region. */
  | 'region-blocked'
  | 'age-restricted'
  /** A scheduled premiere or live stream that has not started. */
  | 'upcoming'
  /** A regular video without a usable duration (the scheduler cannot place it). */
  | 'no-duration';

export interface RegionRestriction {
  allowed?: readonly string[];
  blocked?: readonly string[];
}

/** Subset of a `videos.list` item (exactly what `VIDEO_FIELDS` asks for). */
export interface ApiVideo {
  id: string;
  snippet?: { title?: string; channelTitle?: string; liveBroadcastContent?: string };
  contentDetails?: {
    duration?: string;
    regionRestriction?: RegionRestriction;
    contentRating?: { ytRating?: string };
  };
  status?: { uploadStatus?: string; privacyStatus?: string; embeddable?: boolean; madeForKids?: boolean };
}

/** The verdict on one video, shared by the Worker responses and data/metadata.json. */
export interface VideoCheck {
  id: string;
  title: string;
  channelTitle: string;
  /** Seconds; 0 for live streams and unavailable videos. */
  duration: number;
  live: boolean;
  ok: boolean;
  reason?: UnavailableReason;
  madeForKids?: boolean;
}

/** `blocked` lists the region, or an `allowed` list exists and does not (an empty `allowed` blocks everyone). */
export function isRegionBlocked(restriction: RegionRestriction | undefined, region: string): boolean {
  if (!restriction || !region) return false;
  const r = region.toUpperCase();
  if (restriction.blocked?.some((c) => c.toUpperCase() === r)) return true;
  if (restriction.allowed && !restriction.allowed.some((c) => c.toUpperCase() === r)) return true;
  return false;
}

/** First rule a video breaks, or `null` when it can be embedded and scheduled in `region`. */
export function unavailableReason(video: ApiVideo, region: string): UnavailableReason | null {
  const status = video.status ?? {};
  const broadcast = video.snippet?.liveBroadcastContent;
  const live = broadcast === 'live';
  if (status.privacyStatus === 'private') return 'private';
  if (broadcast === 'upcoming') return 'upcoming';
  // An ongoing live stream reports `uploaded` until it ends and gets processed.
  if (
    status.uploadStatus &&
    status.uploadStatus !== 'processed' &&
    !(live && status.uploadStatus === 'uploaded')
  ) {
    return 'not-processed';
  }
  if (status.embeddable === false) return 'not-embeddable';
  if (isRegionBlocked(video.contentDetails?.regionRestriction, region)) return 'region-blocked';
  if (video.contentDetails?.contentRating?.ytRating === 'ytAgeRestricted') return 'age-restricted';
  if (!live && !parseIsoDuration(video.contentDetails?.duration ?? '')) return 'no-duration';
  return null;
}

function cleanText(text: string | undefined, max: number): string {
  // Titles are untrusted text: drop control characters, collapse whitespace, cap the length.
  const clean = (text ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(clean).length > max
    ? `${Array.from(clean)
        .slice(0, max - 1)
        .join('')}…`
    : clean;
}

export function evaluateVideo(video: ApiVideo, region: string): VideoCheck {
  const reason = unavailableReason(video, region);
  const live = video.snippet?.liveBroadcastContent === 'live';
  const check: VideoCheck = {
    id: video.id,
    title: cleanText(video.snippet?.title, 200),
    channelTitle: cleanText(video.snippet?.channelTitle, 120),
    duration: live ? 0 : (parseIsoDuration(video.contentDetails?.duration ?? '') ?? 0),
    live,
    ok: reason === null,
  };
  if (reason) check.reason = reason;
  if (typeof video.status?.madeForKids === 'boolean') check.madeForKids = video.status.madeForKids;
  return check;
}

/** Verdict for an id that `videos.list` did not return. */
export function missingVideo(id: string): VideoCheck {
  return { id, title: '', channelTitle: '', duration: 0, live: false, ok: false, reason: 'not-found' };
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Data API v3 client
// ---------------------------------------------------------------------------------------------------------------

/** The slice of `fetch` the clients need (keeps the code portable across Workers, Node and tests). */
export type FetchFn = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<Response>;

export class YouTubeApiError extends Error {
  constructor(
    /** HTTP status (0 = network failure). */
    readonly status: number,
    /** Google's error reason, e.g. `quotaExceeded`, `playlistNotFound`, `keyInvalid`. */
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'YouTubeApiError';
  }

  get quotaExceeded(): boolean {
    return ['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'userRateLimitExceeded'].includes(
      this.reason,
    );
  }

  /** The key is missing, wrong, or the API is not enabled for its project. */
  get badKey(): boolean {
    return (
      ['keyInvalid', 'keyExpired', 'accessNotConfigured', 'API_KEY_INVALID'].includes(this.reason) ||
      this.status === 401
    );
  }
}

interface ApiErrorBody {
  error?: { code?: number; message?: string; status?: string; errors?: { reason?: string }[] };
}

interface ListResponse<T> {
  items?: T[];
  nextPageToken?: string;
}

/** Only what the rules above read: smaller responses, same quota cost. */
export const VIDEO_FIELDS =
  'items(id,snippet(title,channelTitle,liveBroadcastContent),contentDetails(duration,regionRestriction,contentRating(ytRating)),status(uploadStatus,privacyStatus,embeddable,madeForKids))';

export interface YouTubeClientOptions {
  apiKey: string;
  fetch?: FetchFn;
  /** Called once per API call (each costs 1 quota unit); handy for logs. */
  onRequest?: (endpoint: string, units: number) => void;
  baseUrl?: string;
}

export class YouTubeClient {
  /** Quota units spent by this client. */
  units = 0;
  /** Units per endpoint (`videos`, `playlistItems`, …). */
  readonly unitsByEndpoint: Record<string, number> = {};
  private readonly apiKey: string;
  private readonly fetchFn: FetchFn;
  private readonly baseUrl: string;
  private readonly onRequest?: (endpoint: string, units: number) => void;

  constructor(options: YouTubeClientOptions) {
    this.apiKey = options.apiKey;
    this.fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
    this.baseUrl = (options.baseUrl ?? 'https://www.googleapis.com/youtube/v3').replace(/\/$/, '');
    this.onRequest = options.onRequest;
  }

  private async get<T>(endpoint: string, params: Record<string, string>): Promise<T> {
    const url = new URL(`${this.baseUrl}/${endpoint}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set('key', this.apiKey);
    this.units += 1;
    this.unitsByEndpoint[endpoint] = (this.unitsByEndpoint[endpoint] ?? 0) + 1;
    this.onRequest?.(endpoint, 1);

    let res: Response;
    try {
      res = await this.fetchFn(url.toString(), { headers: { Accept: 'application/json' } });
    } catch {
      // Never put the URL (it carries the key) or the raw cause into the message.
      throw new YouTubeApiError(0, 'network', `YouTube ${endpoint}.list: network error`);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
      const reason = body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? `http-${res.status}`;
      throw new YouTubeApiError(
        res.status,
        reason,
        `YouTube ${endpoint}.list: HTTP ${res.status} (${reason})`,
      );
    }
    return (await res.json()) as T;
  }

  /** Title and owner of a playlist, or `null` when it does not exist (or is private). */
  async playlistInfo(playlistId: string): Promise<{ title: string; channelTitle: string } | null> {
    const res = await this.get<ListResponse<{ snippet?: { title?: string; channelTitle?: string } }>>(
      'playlists',
      {
        part: 'snippet',
        id: playlistId,
        maxResults: '1',
        fields: 'items(snippet(title,channelTitle))',
      },
    );
    const snippet = res.items?.[0]?.snippet;
    return snippet
      ? { title: cleanText(snippet.title, 200), channelTitle: cleanText(snippet.channelTitle, 120) }
      : null;
  }

  /** Video ids of a playlist in order, without duplicates, capped at `max` (at most ⌈max/50⌉ calls). */
  async playlistVideoIds(playlistId: string, max = MAX_PLAYLIST_ITEMS): Promise<string[]> {
    const ids: string[] = [];
    const seen = new Set<string>();
    const maxPages = Math.max(1, Math.ceil(max / 50));
    let pageToken: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const res = await this.get<ListResponse<{ contentDetails?: { videoId?: string } }>>('playlistItems', {
        part: 'contentDetails',
        playlistId,
        maxResults: '50',
        fields: 'nextPageToken,items(contentDetails(videoId))',
        ...(pageToken ? { pageToken } : {}),
      });
      for (const item of res.items ?? []) {
        const id = item.contentDetails?.videoId;
        if (!id || !VIDEO_ID_RE.test(id) || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
        if (ids.length >= max) return ids;
      }
      pageToken = res.nextPageToken;
      if (!pageToken) break;
    }
    return ids;
  }

  /** Resolves `@handle` to the channel's uploads playlist (1 unit). */
  async channelByHandle(handle: string): Promise<{ title: string; uploads: string } | null> {
    const res = await this.get<
      ListResponse<{
        snippet?: { title?: string };
        contentDetails?: { relatedPlaylists?: { uploads?: string } };
      }>
    >('channels', {
      part: 'snippet,contentDetails',
      forHandle: handle.startsWith('@') ? handle : `@${handle}`,
      fields: 'items(snippet(title),contentDetails(relatedPlaylists(uploads)))',
    });
    const item = res.items?.[0];
    const uploads = item?.contentDetails?.relatedPlaylists?.uploads;
    return item && uploads ? { title: cleanText(item.snippet?.title, 120), uploads } : null;
  }

  /** Raw `videos.list` items for any number of ids (one call per 50). Unknown ids are simply absent. */
  async videos(ids: readonly string[]): Promise<ApiVideo[]> {
    const out: ApiVideo[] = [];
    for (const batch of chunk(ids, MAX_IDS_PER_CALL)) {
      const res = await this.get<ListResponse<ApiVideo>>('videos', {
        part: 'snippet,contentDetails,status',
        id: batch.join(','),
        maxResults: String(MAX_IDS_PER_CALL),
        fields: VIDEO_FIELDS,
      });
      out.push(...(res.items ?? []));
    }
    return out;
  }

  /** Verdict for every valid id (deduplicated, in input order); ids YouTube did not return are `not-found`. */
  async checkVideos(ids: readonly string[], region: string): Promise<Map<string, VideoCheck>> {
    const unique = [...new Set(ids.filter((id) => VIDEO_ID_RE.test(id)))];
    const found = new Map((await this.videos(unique)).map((v) => [v.id, v]));
    return new Map(
      unique.map((id) => {
        const video = found.get(id);
        return [id, video ? evaluateVideo(video, region) : missingVideo(id)];
      }),
    );
  }
}
