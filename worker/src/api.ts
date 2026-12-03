/**
 * The YouTube side of the public API (`GET /resolve`, `GET /videos`), independent of HTTP so it can be tested with
 * a fake client. Response shapes follow the contract the app's builder consumes:
 *
 *   /resolve → {kind, id, title, channelTitle, videos: ResolvedVideo[]}   (≤ 200 videos)
 *   /videos  → {videos: ResolvedVideo[]}                                    (≤ 50 ids)
 */
import {
  MAX_IDS_PER_CALL,
  MAX_PLAYLIST_ITEMS,
  VIDEO_ID_RE,
  YouTubeApiError,
  missingVideo,
  type VideoCheck,
  type YouTubeClient,
  type YouTubeRef,
} from './youtube';

export interface ResolvedVideo {
  id: string;
  title: string;
  /** Seconds (0 for live streams and unavailable videos). */
  duration: number;
  live?: boolean;
  ok: boolean;
  reason?: string;
  channelTitle?: string;
}

export interface ResolveResponse {
  kind: 'playlist' | 'video';
  id: string;
  title: string;
  channelTitle: string;
  videos: ResolvedVideo[];
}

export interface VideosResponse {
  videos: ResolvedVideo[];
}

/** A failure that maps to a 4xx/5xx `{"error": code}` response. */
export class ApiFailure extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
    this.name = 'ApiFailure';
  }
}

export function toResolvedVideo(check: VideoCheck): ResolvedVideo {
  const out: ResolvedVideo = { id: check.id, title: check.title, duration: check.duration, ok: check.ok };
  if (check.live) out.live = true;
  if (!check.ok && check.reason) out.reason = check.reason;
  if (check.channelTitle) out.channelTitle = check.channelTitle;
  return out;
}

/** Stable cache key for a reference: different URLs of the same playlist share one entry. */
export function refCacheKey(ref: YouTubeRef): string {
  return ref.kind === 'handle' ? `handle:${ref.handle.toLowerCase()}` : `${ref.kind}:${ref.id}`;
}

export type IdListParse =
  { ok: true; ids: string[] } | { ok: false; error: 'missing-ids' | 'invalid-ids' | 'too-many-ids' };

/** `ids=a,b,c` → unique valid ids in the given order (1…50). */
export function parseIdList(raw: string | null): IdListParse {
  if (!raw || !raw.trim()) return { ok: false, error: 'missing-ids' };
  if (raw.length > MAX_IDS_PER_CALL * 13) return { ok: false, error: 'too-many-ids' };
  const ids = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!ids.length) return { ok: false, error: 'missing-ids' };
  if (!ids.every((id) => VIDEO_ID_RE.test(id))) return { ok: false, error: 'invalid-ids' };
  const unique = [...new Set(ids)];
  if (unique.length > MAX_IDS_PER_CALL) return { ok: false, error: 'too-many-ids' };
  return { ok: true, ids: unique };
}

/** Translates Data API errors on a playlist into contract errors; quota/network/key problems are re-thrown. */
function playlistFailure(error: unknown): never {
  if (error instanceof YouTubeApiError && !error.quotaExceeded && !error.badKey) {
    if (error.status === 404) throw new ApiFailure('playlist-not-found', 404);
    if (error.status === 403) throw new ApiFailure('playlist-private', 403);
  }
  throw error;
}

async function resolvePlaylist(
  youtube: YouTubeClient,
  playlistId: string,
  region: string,
  known?: { title: string; channelTitle: string },
): Promise<ResolveResponse> {
  let info = known ?? null;
  let ids: string[];
  try {
    info ??= await youtube.playlistInfo(playlistId);
    if (!info) throw new ApiFailure('playlist-not-found', 404);
    ids = await youtube.playlistVideoIds(playlistId);
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    playlistFailure(error);
  }
  const checks = ids.length ? await youtube.checkVideos(ids, region) : new Map<string, VideoCheck>();
  return {
    kind: 'playlist',
    id: playlistId,
    title: info.title,
    channelTitle: info.channelTitle,
    videos: ids.map((id) => toResolvedVideo(checks.get(id) ?? missingVideo(id))),
  };
}

/**
 * Quota cost: video 1 unit; playlist 1 (`playlists.list`) + ⌈n/50⌉ × 2 units (≤ 9); handle the same, with
 * `channels.list` taking the place of `playlists.list`.
 */
export async function resolveRef(
  youtube: YouTubeClient,
  ref: YouTubeRef,
  region: string,
): Promise<ResolveResponse> {
  if (ref.kind === 'handle') {
    const channel = await youtube.channelByHandle(ref.handle);
    if (!channel) throw new ApiFailure('channel-not-found', 404);
    return resolvePlaylist(youtube, channel.uploads, region, {
      title: channel.title,
      channelTitle: channel.title,
    });
  }
  if (ref.kind === 'playlist') return resolvePlaylist(youtube, ref.id, region);

  const check = (await youtube.checkVideos([ref.id], region)).get(ref.id);
  if (!check || check.reason === 'not-found') throw new ApiFailure('video-not-found', 404);
  return {
    kind: 'video',
    id: check.id,
    title: check.title,
    channelTitle: check.channelTitle,
    videos: [toResolvedVideo(check)],
  };
}

/**
 * Worst-case quota cost of `resolveRef`, reserved from the daily budget before calling YouTube (the unused part is
 * given back afterwards): 1 for a video; 9 for a playlist or a handle (1 for `playlists.list` or `channels.list`,
 * plus up to 4 pages of `playlistItems.list` and 4 `videos.list` calls for 200 videos).
 */
export function maxResolveUnits(ref: YouTubeRef): number {
  if (ref.kind === 'video') return 1;
  const calls = Math.ceil(MAX_PLAYLIST_ITEMS / MAX_IDS_PER_CALL);
  return 1 + calls + calls;
}

/** Worst-case quota cost of `lookupVideos`: one `videos.list` call per 50 ids. */
export function maxVideosUnits(ids: readonly string[]): number {
  return Math.max(1, Math.ceil(ids.length / MAX_IDS_PER_CALL));
}

/** Quota cost: 1 unit for up to 50 ids. */
export async function lookupVideos(
  youtube: YouTubeClient,
  ids: string[],
  region: string,
): Promise<VideosResponse> {
  const checks = await youtube.checkVideos(ids, region);
  return { videos: ids.map((id) => toResolvedVideo(checks.get(id) ?? missingVideo(id))) };
}
