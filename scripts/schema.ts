/**
 * Schema of the editable data in data/ (validated by scripts/build-grade.ts).
 */
import { z } from 'zod';

const l10n = z.object({ pt: z.string().min(1), en: z.string().min(1) });
const text = z.union([z.string().min(1), l10n]);
const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'expected HH:MM');
const videoId = z.string().regex(/^[A-Za-z0-9_-]{11}$/, 'expected an 11-char YouTube video id');

export const episodeSchema = z.object({
  id: videoId,
  title: z.string().min(1),
  duration: z.number().int().nonnegative(),
  live: z.boolean().optional(),
});

export const sourceSchema = z.object({
  type: z.enum(['playlist', 'video', 'live']),
  id: z.string().min(5),
  /** Free-form note (title as verified by the curator). */
  title: z.string().optional(),
});

export const programSchema = z.object({
  title: text,
  description: text.optional(),
  creator: z.string().optional(),
  creatorUrl: z.string().url().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  sources: z.array(sourceSchema).default([]),
  /** Drop videos shorter/longer than these (filters Shorts and teasers). 0 = no limit. */
  filter: z
    .object({ minSeconds: z.number().int().nonnegative().default(0), maxSeconds: z.number().int().nonnegative().default(0) })
    .optional(),
  /** Video ids to leave out even if a playlist contains them. */
  exclude: z.array(videoId).default([]),
});

/**
 * data/metadata.json — cache of what YouTube says about each source (titles, durations, availability).
 * Refreshed by `npm run grade:sync` (YouTube Data API) or `npm run grade:probe` (official player, no key).
 * Kept apart from the curation on purpose: YouTube API data must be refreshed at least every 30 days.
 */
export const metadataSchema = z.object({
  generatedAt: z.string(),
  playlists: z.record(
    z.string(),
    z.object({ title: z.string().optional(), videoIds: z.array(videoId), checkedAt: z.string() }),
  ),
  videos: z.record(
    videoId,
    z.object({
      title: z.string(),
      duration: z.number().int().nonnegative(),
      live: z.boolean().optional(),
      channelTitle: z.string().optional(),
      /** false = removed, private, not embeddable, age-restricted or blocked in Brazil. */
      ok: z.boolean().default(true),
      reason: z.string().optional(),
      madeForKids: z.boolean().optional(),
      checkedAt: z.string(),
    }),
  ),
});
export type Metadata = z.infer<typeof metadataSchema>;

const dayKey = z.enum(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);

export const blockSchema = z.object({
  days: z.union([z.enum(['daily', 'weekdays', 'weekend']), z.array(dayKey).min(1)]),
  start: hhmm,
  end: hhmm,
  program: z.string().min(1),
});

export const channelFileSchema = z.object({
  $schema: z.string().optional(),
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'kebab-case id'),
  number: z.number().int().min(1).max(899),
  name: text,
  description: text.optional(),
  lang: z.enum(['pt', 'en', 'multi']),
  category: z.enum(['kids', 'tech', 'science', 'music']),
  timezone: z.string().min(3),
  tags: z.array(z.enum(['kids', 'calm', 'tea', 'bedtime', 'live'])).default([]),
  fallback: z.string().min(1),
  schedule: z.array(blockSchema).min(1),
  programs: z.record(z.string().regex(/^[a-z0-9_]+$/, 'snake_case program id'), programSchema),
});

export const categoriesSchema = z.array(
  z.object({
    id: z.enum(['kids', 'tech', 'science', 'music', 'mine']),
    label: l10n,
    emoji: z.string().min(1),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  }),
);

export type ChannelFile = z.infer<typeof channelFileSchema>;
export type ProgramData = z.infer<typeof programSchema>;
