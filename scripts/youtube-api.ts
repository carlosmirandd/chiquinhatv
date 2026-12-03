/**
 * Pure helpers for `scripts/sync-youtube.ts` (unit-tested in youtube-api.test.ts).
 *
 * The YouTube rules themselves (URL and ISO-8601 parsing, availability verdicts, the Data API client) live in
 * `worker/src/youtube.ts` and are re-exported from here: the deploy-time sync and the Worker's weekly revalidation
 * use the very same code, so they can never disagree about whether a video is playable.
 */
import type { VideoCheck } from '../worker/src/youtube';
import type { ChannelFile, Metadata } from './schema';

export * from '../worker/src/youtube';

export type MetadataVideo = Metadata['videos'][string];
export type MetadataPlaylist = Metadata['playlists'][string];

/** YouTube API data may be kept for at most 30 days (Developer Policies III.E.4). */
export const MAX_AGE_DAYS = 30;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------------------------------------------
// CLI and environment
// ---------------------------------------------------------------------------------------------------------------

export interface SyncArgs {
  /** Fetch and report, but do not write data/metadata.json. */
  dry: boolean;
  help: boolean;
  /** Region override (default: YOUTUBE_REGION or BR). */
  region?: string;
  /** Unknown flags, reported as an error. */
  unknown: string[];
}

export function parseSyncArgs(argv: readonly string[]): SyncArgs {
  const args: SyncArgs = { dry: false, help: false, unknown: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--dry' || arg === '--dry-run' || arg === '-n') args.dry = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg.startsWith('--region=')) args.region = arg.slice('--region='.length).toUpperCase();
    else if (arg === '--region' && argv[i + 1]) args.region = (argv[++i] ?? '').toUpperCase();
    else args.unknown.push(arg);
  }
  if (args.region !== undefined && !/^[A-Z]{2}$/.test(args.region))
    args.unknown.push(`--region=${args.region}`);
  return args;
}

/**
 * Minimal `.env` reader (KEY=value, `export KEY=value`, quotes, # comments). Values are returned, never printed.
 */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key = '', rest = ''] = m;
    let value = rest.trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.indexOf(quote, 1) > 0) {
      value = value.slice(1, value.indexOf(quote, 1));
      if (quote === '"') value = value.replace(/\\n/g, '\n');
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    out[key] = value;
  }
  return out;
}

/** Removes every occurrence of `secret` from a message (defence in depth: errors never include the URL anyway). */
export function redactSecret(text: string, secret: string | undefined): string {
  return secret && secret.length >= 4 ? text.split(secret).join('***') : text;
}

// ---------------------------------------------------------------------------------------------------------------
// Curation → what to fetch
// ---------------------------------------------------------------------------------------------------------------

export interface SourceSet {
  playlists: string[];
  videos: string[];
  /** 24/7 live streams (also fetched with videos.list). */
  live: string[];
}

/** Every playlist and video id referenced by the channel files, deduplicated and sorted. */
export function collectSources(channels: readonly ChannelFile[]): SourceSet {
  const playlists = new Set<string>();
  const videos = new Set<string>();
  const live = new Set<string>();
  for (const channel of channels) {
    for (const program of Object.values(channel.programs)) {
      for (const source of program.sources) {
        if (source.type === 'playlist') playlists.add(source.id);
        else if (source.type === 'live') live.add(source.id);
        else videos.add(source.id);
      }
    }
  }
  const sorted = (s: Set<string>) => [...s].sort();
  return { playlists: sorted(playlists), videos: sorted(videos), live: sorted(live) };
}

// ---------------------------------------------------------------------------------------------------------------
// API verdicts → data/metadata.json
// ---------------------------------------------------------------------------------------------------------------

/**
 * A metadata entry from a fresh verdict: only what the API returned now, stamped `checkedAt`.
 *
 * When YouTube no longer returns a video (`not-found`), the previous title, duration and channel are kept for the
 * curator's reference, marked unavailable, but only together with the date they were really fetched: they expire 30
 * days after that, like any API data, instead of being re-stamped by every sync. Older ones are dropped.
 */
export function toMetadataVideo(
  check: VideoCheck,
  previous: MetadataVideo | undefined,
  checkedAt: string,
): MetadataVideo {
  if (check.reason === 'not-found') {
    const keep = previous && isFresh(previous.checkedAt, new Date(checkedAt)) ? previous : undefined;
    const entry: MetadataVideo = {
      title: keep?.title ?? '',
      duration: keep?.duration ?? 0,
      ok: false,
      reason: check.reason,
      checkedAt: keep?.checkedAt ?? checkedAt,
    };
    if (keep?.channelTitle) entry.channelTitle = keep.channelTitle;
    if (keep?.madeForKids !== undefined) entry.madeForKids = keep.madeForKids;
    return entry;
  }
  const entry: MetadataVideo = { title: check.title, duration: check.duration, ok: check.ok, checkedAt };
  if (check.live) entry.live = true;
  if (check.channelTitle) entry.channelTitle = check.channelTitle;
  if (check.reason) entry.reason = check.reason;
  if (check.madeForKids !== undefined) entry.madeForKids = check.madeForKids;
  return entry;
}

export function isFresh(checkedAt: string | undefined, now: Date, maxAgeDays = MAX_AGE_DAYS): boolean {
  const t = checkedAt ? Date.parse(checkedAt) : NaN;
  return Number.isFinite(t) && now.getTime() - t < maxAgeDays * DAY_MS;
}

export interface MergeInput {
  previous: Metadata | null;
  /** Playlists fetched now. */
  playlists: Record<string, Omit<MetadataPlaylist, 'checkedAt'>>;
  /** Videos fetched now (already in metadata format). */
  videos: Record<string, MetadataVideo>;
  now: Date;
  maxAgeDays?: number;
}

export interface MergeResult {
  metadata: Metadata;
  /** Older entries kept because they were checked less than `maxAgeDays` ago. */
  kept: { playlists: number; videos: number };
  /** Older entries dropped because they are too old to keep. */
  dropped: { playlists: number; videos: number };
}

const sortKeys = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/**
 * Fresh data wins. Entries that were not refetched (a playlist that failed this time, an id no longer in the
 * curation) survive only while younger than 30 days, so nothing from the API outlives the policy limit.
 * Output keys are sorted for stable, diff-friendly files.
 */
export function mergeMetadata(input: MergeInput): MergeResult {
  const checkedAt = input.now.toISOString();
  const maxAge = input.maxAgeDays ?? MAX_AGE_DAYS;
  const playlists: Metadata['playlists'] = {};
  const videos: Metadata['videos'] = {};
  const kept = { playlists: 0, videos: 0 };
  const dropped = { playlists: 0, videos: 0 };

  for (const [id, entry] of Object.entries(input.previous?.playlists ?? {})) {
    if (id in input.playlists) continue;
    if (isFresh(entry.checkedAt, input.now, maxAge)) {
      playlists[id] = entry;
      kept.playlists++;
    } else dropped.playlists++;
  }
  for (const [id, entry] of Object.entries(input.playlists)) playlists[id] = { ...entry, checkedAt };

  for (const [id, entry] of Object.entries(input.previous?.videos ?? {})) {
    if (id in input.videos) continue;
    if (isFresh(entry.checkedAt, input.now, maxAge)) {
      videos[id] = entry;
      kept.videos++;
    } else dropped.videos++;
  }
  Object.assign(videos, input.videos);

  return {
    metadata: { generatedAt: checkedAt, playlists: sortKeys(playlists), videos: sortKeys(videos) },
    kept,
    dropped,
  };
}

/** Same layout as `npm run grade:probe` writes (one space indent keeps the file compact but diffable). */
export function serializeMetadata(metadata: Metadata): string {
  return `${JSON.stringify(metadata, null, 1)}\n`;
}

export interface CheckSummary {
  total: number;
  ok: number;
  unavailable: number;
  live: number;
  byReason: Record<string, number>;
}

export function summarizeChecks(checks: Iterable<VideoCheck>): CheckSummary {
  const summary: CheckSummary = { total: 0, ok: 0, unavailable: 0, live: 0, byReason: {} };
  for (const check of checks) {
    summary.total++;
    if (check.live) summary.live++;
    if (check.ok) summary.ok++;
    else {
      summary.unavailable++;
      const reason = check.reason ?? 'unknown';
      summary.byReason[reason] = (summary.byReason[reason] ?? 0) + 1;
    }
  }
  return summary;
}

export interface MetadataDiff {
  /** Videos new to the file. */
  added: string[];
  /** Videos that left the file. */
  removed: string[];
  /** Were playable, now are not. */
  lost: string[];
  /** Were unavailable, now play again. */
  recovered: string[];
}

export function diffMetadata(previous: Metadata | null, next: Metadata): MetadataDiff {
  const before = previous?.videos ?? {};
  const diff: MetadataDiff = { added: [], removed: [], lost: [], recovered: [] };
  for (const [id, entry] of Object.entries(next.videos)) {
    const old = before[id];
    if (!old) diff.added.push(id);
    else if (old.ok && !entry.ok) diff.lost.push(id);
    else if (!old.ok && entry.ok) diff.recovered.push(id);
  }
  for (const id of Object.keys(before)) if (!(id in next.videos)) diff.removed.push(id);
  return diff;
}

/** Live sources whose stream is over (the id now points to a regular video or a replay). */
export function endedLiveSources(
  liveIds: readonly string[],
  checks: ReadonlyMap<string, VideoCheck>,
): string[] {
  return liveIds.filter((id) => {
    const check = checks.get(id);
    return !!check && check.ok && !check.live;
  });
}
