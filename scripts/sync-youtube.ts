/**
 * Refreshes data/metadata.json (titles, durations, availability) from the YouTube Data API v3.
 *
 *   npm run grade:sync                  fetch everything the curation references and write data/metadata.json
 *   npm run grade:sync -- --dry         fetch and print what would change, write nothing
 *   npm run grade:sync -- --region PT   check availability for another region (default: YOUTUBE_REGION or BR)
 *
 * Needs YOUTUBE_API_KEY in the environment or in .env (see .env.example). The key is never printed.
 *
 * What it does:
 * 1. reads data/channels/*.json (validated with scripts/schema.ts);
 * 2. expands every playlist source with playlistItems.list (≤ 200 videos each);
 * 3. checks every video with videos.list (50 per call) using the same rules as the Worker
 *    (embeddable, public/unlisted, processed, not blocked in the region, not age-restricted, not upcoming);
 * 4. writes data/metadata.json; entries that were not refetched survive only while younger than 30 days.
 *
 * The file is git-ignored on purpose: YouTube API data may not be stored for more than 30 days, so the deploy
 * workflow regenerates it every week. Exit codes: 0 ok, 1 configuration/API error, 2 invalid arguments.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { annotate } from './github-actions';
import { channelFileSchema, metadataSchema, type ChannelFile, type Metadata } from './schema';
import {
  MAX_AGE_DAYS,
  YouTubeApiError,
  YouTubeClient,
  collectSources,
  diffMetadata,
  endedLiveSources,
  mergeMetadata,
  parseDotEnv,
  parseSyncArgs,
  redactSecret,
  serializeMetadata,
  summarizeChecks,
  toMetadataVideo,
  type MetadataPlaylist,
  type MetadataVideo,
} from './youtube-api';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CHANNELS_DIR = join(ROOT, 'data', 'channels');
const META_PATH = join(ROOT, 'data', 'metadata.json');
const ENV_PATH = join(ROOT, '.env');
const DAILY_QUOTA = 10_000;

const USAGE = `Usage: npm run grade:sync [-- --dry] [-- --region XX]

  --dry, -n        fetch and report, but do not write data/metadata.json
  --region XX      ISO country code used for region restrictions (default: YOUTUBE_REGION or BR)
  --help, -h       show this help

Needs YOUTUBE_API_KEY in the environment or in .env.`;

/** Environment first, then .env (read manually: no dotenv dependency). */
function loadEnv(): { apiKey: string | undefined; region: string | undefined } {
  const file = existsSync(ENV_PATH) ? parseDotEnv(readFileSync(ENV_PATH, 'utf8')) : {};
  const pick = (name: string) => process.env[name]?.trim() || file[name]?.trim() || undefined;
  return { apiKey: pick('YOUTUBE_API_KEY'), region: pick('YOUTUBE_REGION') };
}

function readChannels(): { channels: ChannelFile[]; errors: string[] } {
  const channels: ChannelFile[] = [];
  const errors: string[] = [];
  const files = existsSync(CHANNELS_DIR)
    ? readdirSync(CHANNELS_DIR)
        .filter((f) => f.endsWith('.json'))
        .sort()
    : [];
  if (!files.length) errors.push('no channel files in data/channels');
  for (const file of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(CHANNELS_DIR, file), 'utf8'));
    } catch (e) {
      errors.push(`${file}: invalid JSON (${(e as Error).message})`);
      continue;
    }
    const parsed = channelFileSchema.safeParse(raw);
    if (parsed.success) channels.push(parsed.data);
    else
      for (const issue of parsed.error.issues)
        errors.push(`${file}: ${issue.path.join('.')}: ${issue.message}`);
  }
  return { channels, errors };
}

function readPreviousMetadata(): Metadata | null {
  if (!existsSync(META_PATH)) return null;
  try {
    return metadataSchema.parse(JSON.parse(readFileSync(META_PATH, 'utf8')));
  } catch (e) {
    console.warn(
      `⚠ data/metadata.json is unreadable and will be rebuilt (${(e as Error).message.split('\n')[0]})`,
    );
    return null;
  }
}

/** Human hint for the API errors people actually hit. */
function explain(error: YouTubeApiError): string {
  if (error.quotaExceeded)
    return 'Daily quota exceeded. It resets at midnight Pacific Time; try again later.';
  if (error.badKey)
    return 'The API key was rejected. Check YOUTUBE_API_KEY and that "YouTube Data API v3" is enabled for its project.';
  if (error.status === 0) return 'Network error while calling the YouTube Data API.';
  return `The YouTube Data API answered HTTP ${error.status} (${error.reason}).`;
}

const fmt = (n: number) => n.toLocaleString('en-US');
const list = (ids: string[], max = 12) =>
  ids.slice(0, max).join(', ') + (ids.length > max ? `, … (+${ids.length - max})` : '');

async function main(): Promise<number> {
  const args = parseSyncArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  if (args.unknown.length) {
    console.error(`✖ Unknown argument(s): ${args.unknown.join(' ')}\n\n${USAGE}`);
    return 2;
  }

  const env = loadEnv();
  if (!env.apiKey) {
    console.error(
      '✖ YOUTUBE_API_KEY is not set.\n' +
        '  Put it in .env (copy .env.example) or export it in the shell. See docs/SETUP.md, step 2.\n' +
        '  No key? `npm run grade:probe` reads titles and durations through the official player instead.',
    );
    return 1;
  }
  const region = args.region ?? env.region?.toUpperCase() ?? 'BR';

  const { channels, errors } = readChannels();
  if (errors.length) {
    for (const e of errors) console.error(`✖ ${e}`);
    console.error('\nFix the channel files first (`npm run grade:check` shows every problem).');
    return 1;
  }

  const sources = collectSources(channels);
  const previous = readPreviousMetadata();
  const now = new Date();
  const checkedAt = now.toISOString();
  const youtube = new YouTubeClient({ apiKey: env.apiKey });

  console.log(
    `▸ ${channels.length} channel(s): ${sources.playlists.length} playlist(s), ${sources.videos.length} video(s), ` +
      `${sources.live.length} live stream(s) · region ${region}${args.dry ? ' · dry run' : ''}`,
  );

  // 1. Playlists → video ids. A playlist that disappeared is a curation problem, not a reason to abort the sync.
  const playlists: Record<string, Omit<MetadataPlaylist, 'checkedAt'>> = {};
  const failedPlaylists: { id: string; reason: string }[] = [];
  for (const id of sources.playlists) {
    try {
      const info = await youtube.playlistInfo(id);
      if (!info) {
        failedPlaylists.push({ id, reason: 'not found or private' });
        continue;
      }
      const videoIds = await youtube.playlistVideoIds(id);
      playlists[id] = { ...(info.title ? { title: info.title } : {}), videoIds };
      console.log(`  ${id}  ${String(videoIds.length).padStart(3)} videos  ${info.title}`);
    } catch (error) {
      const recoverable =
        error instanceof YouTubeApiError &&
        !error.quotaExceeded &&
        !error.badKey &&
        (error.status === 403 || error.status === 404);
      if (!recoverable) throw error;
      failedPlaylists.push({ id, reason: error.reason });
    }
  }

  // 2. Every video id → verdict.
  const ids = [
    ...new Set([...Object.values(playlists).flatMap((p) => p.videoIds), ...sources.videos, ...sources.live]),
  ];
  const checks = await youtube.checkVideos(ids, region);
  const videos: Record<string, MetadataVideo> = {};
  for (const [id, check] of checks) videos[id] = toMetadataVideo(check, previous?.videos[id], checkedAt);

  // 3. Merge with what is still fresh, validate, write.
  const { metadata, kept, dropped } = mergeMetadata({ previous, playlists, videos, now });
  metadataSchema.parse(metadata);
  const diff = diffMetadata(previous, metadata);
  const summary = summarizeChecks(checks.values());
  const ended = endedLiveSources(sources.live, checks);

  console.log('');
  console.log(
    `✔ ${fmt(summary.ok)} of ${fmt(summary.total)} videos are playable${summary.live ? ` (${summary.live} live now)` : ''}`,
  );
  if (summary.unavailable) {
    const reasons = Object.entries(summary.byReason)
      .sort(([, a], [, b]) => b - a)
      .map(([reason, n]) => `${reason} ${n}`)
      .join(', ');
    console.log(`⚠ ${fmt(summary.unavailable)} unavailable (${reasons}): they are kept out of the grade`);
  }
  for (const p of failedPlaylists) {
    const keptOld = !!metadata.playlists[p.id];
    console.warn(
      `⚠ playlist ${p.id}: ${p.reason}${keptOld ? ` (keeping the copy checked < ${MAX_AGE_DAYS} days ago)` : ''}`,
    );
  }
  if (ended.length) {
    // grade:build leaves these out (a replay is not a 24/7 stream); the curator has to point them at the new stream.
    const message = `live source(s) no longer live, left out of the grade (replace each id with the channel's current stream): ${list(ended)}`;
    console.warn(`⚠ ${message}`);
    annotate('warning', 'Live source ended', [message]);
  }
  if (diff.lost.length) console.warn(`⚠ became unavailable since the last sync: ${list(diff.lost)}`);
  if (diff.recovered.length) console.log(`✔ playable again: ${list(diff.recovered)}`);
  if (kept.videos || kept.playlists || dropped.videos || dropped.playlists) {
    console.log(
      `  older entries: kept ${kept.playlists} playlist(s) + ${kept.videos} video(s) checked < ${MAX_AGE_DAYS} days ago, ` +
        `dropped ${dropped.playlists} + ${dropped.videos} older ones`,
    );
  }
  const byEndpoint = Object.entries(youtube.unitsByEndpoint)
    .map(([endpoint, units]) => `${endpoint}.list ${units}`)
    .join(', ');
  console.log(
    `  quota: ${fmt(youtube.units)} unit(s) of ${fmt(DAILY_QUOTA)}/day${byEndpoint ? ` (${byEndpoint})` : ''}`,
  );

  if (args.dry) {
    console.log(
      `\nDry run: data/metadata.json not written (+${diff.added.length} new, −${diff.removed.length} removed).`,
    );
  } else {
    writeFileSync(META_PATH, serializeMetadata(metadata));
    console.log(
      `\n✔ wrote data/metadata.json (${fmt(Object.keys(metadata.videos).length)} videos). Next: npm run grade:build`,
    );
  }
  return 0;
}

let apiKeyForRedaction: string | undefined;
try {
  apiKeyForRedaction = loadEnv().apiKey;
} catch {
  apiKeyForRedaction = undefined;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    const message =
      error instanceof YouTubeApiError
        ? `${error.message}\n  ${explain(error)}`
        : String((error as Error)?.stack ?? error);
    console.error(`✖ ${redactSecret(message, apiKeyForRedaction)}`);
    process.exit(1);
  },
);
