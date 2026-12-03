import { describe, expect, it } from 'vitest';
import { channelFileSchema, metadataSchema, type ChannelFile, type Metadata } from './schema';
import {
  collectSources,
  diffMetadata,
  endedLiveSources,
  isFresh,
  mergeMetadata,
  parseDotEnv,
  parseIsoDuration,
  parseSyncArgs,
  redactSecret,
  serializeMetadata,
  summarizeChecks,
  toMetadataVideo,
  type VideoCheck,
} from './youtube-api';

const A = 'aaaaaaaaaaa';
const B = 'bbbbbbbbbbb';
const C = 'ccccccccccc';
const PL = 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf';
const now = new Date('2026-12-07T10:00:00.000Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();

const check = (id: string, patch: Partial<VideoCheck> = {}): VideoCheck => ({
  id,
  title: `Vídeo ${id}`,
  channelTitle: 'Criador',
  duration: 300,
  live: false,
  ok: true,
  ...patch,
});

describe('shared YouTube rules', () => {
  it('re-exports the Worker helpers (one implementation for both)', () => {
    expect(parseIsoDuration('PT1M5S')).toBe(65);
  });
});

describe('parseSyncArgs', () => {
  it('reads flags', () => {
    expect(parseSyncArgs([])).toEqual({ dry: false, help: false, unknown: [] });
    expect(parseSyncArgs(['--dry'])).toMatchObject({ dry: true });
    expect(parseSyncArgs(['-n', '--region', 'pt'])).toMatchObject({ dry: true, region: 'PT', unknown: [] });
    expect(parseSyncArgs(['--region=us', '-h'])).toMatchObject({ region: 'US', help: true });
  });

  it('collects unknown or invalid arguments', () => {
    expect(parseSyncArgs(['--all', 'x']).unknown).toEqual(['--all', 'x']);
    expect(parseSyncArgs(['--region=brazil']).unknown).toEqual(['--region=BRAZIL']);
  });
});

describe('parseDotEnv', () => {
  it('reads plain, exported and quoted values and ignores comments', () => {
    const env = parseDotEnv(
      [
        '# comment',
        'YOUTUBE_API_KEY=abc123 # trailing comment',
        'export YOUTUBE_REGION = "PT"',
        "VITE_WORKER_URL='https://x.workers.dev/#frag'",
        'EMPTY=',
        'not a line',
        'MULTI="a\\nb"',
      ].join('\r\n'),
    );
    expect(env).toEqual({
      YOUTUBE_API_KEY: 'abc123',
      YOUTUBE_REGION: 'PT',
      VITE_WORKER_URL: 'https://x.workers.dev/#frag',
      EMPTY: '',
      MULTI: 'a\nb',
    });
  });
});

describe('redactSecret', () => {
  it('replaces every occurrence of the key', () => {
    expect(redactSecret('GET ?key=AIzaSECRET&x=AIzaSECRET', 'AIzaSECRET')).toBe('GET ?key=***&x=***');
    expect(redactSecret('nothing here', undefined)).toBe('nothing here');
  });
});

describe('collectSources', () => {
  it('collects every playlist, video and live id once, sorted', () => {
    const channel = (id: string, programs: Record<string, unknown>): ChannelFile =>
      channelFileSchema.parse({
        id,
        number: id === 'um' ? 101 : 102,
        name: id,
        lang: 'pt',
        category: 'kids',
        timezone: 'America/Sao_Paulo',
        fallback: Object.keys(programs)[0],
        schedule: [{ days: 'daily', start: '00:00', end: '24:00', program: Object.keys(programs)[0] }],
        programs,
      });
    const sources = collectSources([
      channel('um', {
        p_a: {
          title: 'A',
          sources: [
            { type: 'playlist', id: PL },
            { type: 'video', id: B },
          ],
        },
        p_b: { title: 'B', sources: [{ type: 'live', id: C }] },
      }),
      channel('dois', {
        p_c: {
          title: 'C',
          sources: [
            { type: 'video', id: A },
            { type: 'playlist', id: PL },
          ],
        },
      }),
    ]);
    expect(sources).toEqual({ playlists: [PL], videos: [A, B], live: [C] });
  });
});

describe('toMetadataVideo', () => {
  it('stores a fresh verdict', () => {
    expect(toMetadataVideo(check(A, { madeForKids: true }), undefined, now.toISOString())).toEqual({
      title: `Vídeo ${A}`,
      duration: 300,
      channelTitle: 'Criador',
      ok: true,
      madeForKids: true,
      checkedAt: now.toISOString(),
    });
  });

  it('marks live streams', () => {
    expect(toMetadataVideo(check(C, { live: true, duration: 0 }), undefined, 'x')).toMatchObject({
      live: true,
      duration: 0,
      ok: true,
    });
  });

  describe('a video that disappeared', () => {
    const previous = {
      title: 'Antigo',
      duration: 200,
      channelTitle: 'Velho',
      madeForKids: true,
      ok: true,
      checkedAt: daysAgo(7),
    };
    const missing: VideoCheck = {
      id: A,
      title: '',
      channelTitle: '',
      duration: 0,
      live: false,
      ok: false,
      reason: 'not-found',
    };

    it('keeps the old title and duration, marked unavailable, with the date they were fetched', () => {
      expect(toMetadataVideo(missing, previous, now.toISOString())).toEqual({
        title: 'Antigo',
        duration: 200,
        channelTitle: 'Velho',
        madeForKids: true,
        ok: false,
        reason: 'not-found',
        checkedAt: daysAgo(7),
      });
    });

    it('drops the old API data once it is 30 days old instead of re-stamping it', () => {
      const old = { ...previous, checkedAt: daysAgo(30) };
      expect(toMetadataVideo(missing, old, now.toISOString())).toEqual({
        title: '',
        duration: 0,
        ok: false,
        reason: 'not-found',
        checkedAt: now.toISOString(),
      });
    });

    it('expires through mergeMetadata 30 days after the data was really fetched', () => {
      let metadata: Metadata = {
        generatedAt: daysAgo(40),
        playlists: {},
        videos: { [A]: { ...previous, checkedAt: daysAgo(40) } },
      };
      // Week after week the curation still lists the deleted video: its API title must not live forever.
      for (const day of [0, 7, 14, 45]) {
        const at = new Date(now.getTime() + day * 86_400_000);
        const videos = { [A]: toMetadataVideo(missing, metadata.videos[A], at.toISOString()) };
        metadata = mergeMetadata({ previous: metadata, playlists: {}, videos, now: at }).metadata;
        expect(metadata.videos[A]).toMatchObject({ title: '', duration: 0, ok: false, reason: 'not-found' });
        expect(metadata.videos[A]).not.toHaveProperty('channelTitle');
      }
    });
  });

  it('never copies older API fields into a fresh verdict', () => {
    const previous = { title: 'Antigo', duration: 200, channelTitle: 'Velho', madeForKids: true, ok: true, checkedAt: daysAgo(40) };
    expect(toMetadataVideo(check(A, { channelTitle: '' }), previous, now.toISOString())).toEqual({
      title: `Vídeo ${A}`,
      duration: 300,
      ok: true,
      checkedAt: now.toISOString(),
    });
  });

  it('records the reason of other failures', () => {
    expect(
      toMetadataVideo(check(A, { ok: false, reason: 'region-blocked' }), undefined, 'now'),
    ).toMatchObject({
      ok: false,
      reason: 'region-blocked',
      duration: 300,
    });
  });
});

describe('mergeMetadata', () => {
  const previous: Metadata = {
    generatedAt: daysAgo(7),
    playlists: {
      PLfresh00000000: { title: 'Fresca', videoIds: [B], checkedAt: daysAgo(10) },
      PLstale00000000: { videoIds: [C], checkedAt: daysAgo(31) },
      [PL]: { title: 'Velha', videoIds: [], checkedAt: daysAgo(7) },
    },
    videos: {
      [A]: { title: 'old A', duration: 1, ok: true, checkedAt: daysAgo(7) },
      [B]: { title: 'B', duration: 2, ok: true, checkedAt: daysAgo(29) },
      [C]: { title: 'C', duration: 3, ok: true, checkedAt: daysAgo(30) },
    },
  };

  it('prefers fresh data and keeps older entries only while younger than 30 days', () => {
    const result = mergeMetadata({
      previous,
      playlists: { [PL]: { title: 'Nova', videoIds: [A] } },
      videos: { [A]: { title: 'new A', duration: 10, ok: true, checkedAt: now.toISOString() } },
      now,
    });
    expect(result.metadata.generatedAt).toBe(now.toISOString());
    expect(result.metadata.playlists[PL]).toEqual({
      title: 'Nova',
      videoIds: [A],
      checkedAt: now.toISOString(),
    });
    // Keys are sorted (code-unit order) for stable diffs.
    expect(Object.keys(result.metadata.playlists)).toEqual(['PLfresh00000000', PL]);
    expect(result.metadata.videos[A]?.title).toBe('new A');
    expect(Object.keys(result.metadata.videos)).toEqual([A, B]);
    expect(result.kept).toEqual({ playlists: 1, videos: 1 });
    expect(result.dropped).toEqual({ playlists: 1, videos: 1 });
    expect(() => metadataSchema.parse(result.metadata)).not.toThrow();
  });

  it('starts from scratch without a previous file', () => {
    const result = mergeMetadata({ previous: null, playlists: {}, videos: {}, now });
    expect(result.metadata).toEqual({ generatedAt: now.toISOString(), playlists: {}, videos: {} });
  });

  it('serializes deterministically with a trailing newline', () => {
    const text = serializeMetadata(mergeMetadata({ previous, playlists: {}, videos: {}, now }).metadata);
    expect(text.endsWith('}\n')).toBe(true);
    expect(JSON.parse(text)).toBeTruthy();
  });
});

describe('isFresh', () => {
  it('compares against the 30-day limit', () => {
    expect(isFresh(daysAgo(29.9), now)).toBe(true);
    expect(isFresh(daysAgo(30), now)).toBe(false);
    expect(isFresh('garbage', now)).toBe(false);
    expect(isFresh(undefined, now)).toBe(false);
  });
});

describe('reporting', () => {
  it('summarizes verdicts by reason', () => {
    expect(
      summarizeChecks([
        check(A),
        check(B, { ok: false, reason: 'not-found' }),
        check(C, { live: true }),
        check('ddddddddddd', { ok: false, reason: 'not-found' }),
      ]),
    ).toEqual({ total: 4, ok: 2, unavailable: 2, live: 1, byReason: { 'not-found': 2 } });
  });

  it('diffs two metadata files', () => {
    const before: Metadata = {
      generatedAt: 'x',
      playlists: {},
      videos: {
        [A]: { title: 'A', duration: 1, ok: true, checkedAt: 'x' },
        [B]: { title: 'B', duration: 1, ok: false, checkedAt: 'x' },
        [C]: { title: 'C', duration: 1, ok: true, checkedAt: 'x' },
      },
    };
    const after: Metadata = {
      generatedAt: 'y',
      playlists: {},
      videos: {
        [A]: { title: 'A', duration: 1, ok: false, checkedAt: 'y' },
        [B]: { title: 'B', duration: 1, ok: true, checkedAt: 'y' },
        ddddddddddd: { title: 'D', duration: 1, ok: true, checkedAt: 'y' },
      },
    };
    expect(diffMetadata(before, after)).toEqual({
      added: ['ddddddddddd'],
      removed: [C],
      lost: [A],
      recovered: [B],
    });
    expect(diffMetadata(null, after).added).toHaveLength(3);
  });

  it('spots live sources whose stream ended', () => {
    const checks = new Map([
      [A, check(A, { live: true })],
      [B, check(B)],
      [C, check(C, { ok: false, reason: 'not-found' })],
    ]);
    expect(endedLiveSources([A, B, C], checks)).toEqual([B]);
  });
});
