import { describe, expect, it } from 'vitest';
import {
  YouTubeApiError,
  YouTubeClient,
  evaluateVideo,
  isRegionBlocked,
  parseIsoDuration,
  parseYouTubeInput,
  unavailableReason,
  type ApiVideo,
  type FetchFn,
} from './youtube';

const VID = 'dQw4w9WgXcQ';
const PL = 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf';

describe('parseIsoDuration', () => {
  it.each([
    ['PT4M13S', 253],
    ['PT1H', 3600],
    ['PT1H2M3S', 3723],
    ['PT59S', 59],
    ['P1DT2H', 93_600],
    ['P1W', 604_800],
    ['P0D', 0],
    ['PT0S', 0],
    ['PT15.6S', 16],
    ['pt2m', 120],
  ])('%s → %i s', (iso, seconds) => expect(parseIsoDuration(iso)).toBe(seconds));

  it.each(['', 'P', 'PT', 'P1DT', '4:13', 'P1Y', 'P2M', 'PT-5S', 'abc'])('rejects %j', (iso) =>
    expect(parseIsoDuration(iso)).toBeNull(),
  );
});

describe('parseYouTubeInput', () => {
  const video = (id = VID) => ({ ok: true, ref: { kind: 'video', id } });
  const playlist = (id = PL) => ({ ok: true, ref: { kind: 'playlist', id } });
  const error = (code: string) => ({ ok: false, error: code });

  it.each([
    [`https://www.youtube.com/watch?v=${VID}`, video()],
    [`https://youtube.com/watch?v=${VID}&t=42s`, video()],
    [`http://m.youtube.com/watch?feature=share&v=${VID}`, video()],
    [`youtube.com/watch?v=${VID}`, video()],
    [`https://youtu.be/${VID}`, video()],
    [`https://youtu.be/${VID}?si=AbC123&t=10`, video()],
    [`https://www.youtube.com/embed/${VID}?rel=0`, video()],
    [`https://www.youtube-nocookie.com/embed/${VID}`, video()],
    [`https://www.youtube.com/live/${VID}?feature=shared`, video()],
    [`https://music.youtube.com/watch?v=${VID}`, video()],
    [VID, video()],
    [`  ${VID}  `, video()],
  ])('video: %s', (input, expected) => expect(parseYouTubeInput(input)).toEqual(expected));

  it.each([
    [`https://www.youtube.com/playlist?list=${PL}`, playlist()],
    [`https://music.youtube.com/playlist?list=${PL}`, playlist()],
    [`https://www.youtube.com/watch?v=${VID}&list=${PL}&index=3`, playlist()],
    [`https://youtu.be/${VID}?list=${PL}`, playlist()],
    [`https://www.youtube.com/embed/videoseries?list=${PL}`, playlist()],
    [`https://music.youtube.com/browse/VL${PL}`, playlist()],
    [PL, playlist()],
    ['OLAK5uy_kJ1C2c3D4e5F6g7H8i9J0kLmNoPqRsTuV', playlist('OLAK5uy_kJ1C2c3D4e5F6g7H8i9J0kLmNoPqRsTuV')],
    // A channel is imported through its public uploads playlist (UC… → UU…).
    ['https://www.youtube.com/channel/UCSJ4gkVC6NrvII8umztf0Ow', playlist('UUSJ4gkVC6NrvII8umztf0Ow')],
    ['UCSJ4gkVC6NrvII8umztf0Ow', playlist('UUSJ4gkVC6NrvII8umztf0Ow')],
  ])('playlist: %s', (input, expected) => expect(parseYouTubeInput(input)).toEqual(expected));

  it('keeps the video when the list is an auto-generated mix', () => {
    expect(parseYouTubeInput(`https://www.youtube.com/watch?v=${VID}&list=RD${VID}`)).toEqual(video());
  });

  it('keeps the video when the list is the temporary watch queue (TL…), as the app does', () => {
    expect(parseYouTubeInput(`https://www.youtube.com/watch?v=${VID}&list=TLPQMDMxMjIwMjZ3x1Yz`)).toEqual(
      video(),
    );
    expect(parseYouTubeInput('https://www.youtube.com/playlist?list=TLGGa1b2c3d4e5f6g7h8')).toEqual(
      error('unsupported-playlist'),
    );
  });

  it('understands channel handles', () => {
    expect(parseYouTubeInput('https://www.youtube.com/@LofiGirl/videos')).toEqual({
      ok: true,
      ref: { kind: 'handle', handle: '@LofiGirl' },
    });
    expect(parseYouTubeInput('@MundoBita')).toEqual({
      ok: true,
      ref: { kind: 'handle', handle: '@MundoBita' },
    });
    expect(parseYouTubeInput('https://youtube.com/@galinha%C3%A7%C3%A3o')).toEqual({
      ok: true,
      ref: { kind: 'handle', handle: '@galinhação' },
    });
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    [`https://www.youtube.com/shorts/${VID}`, 'shorts'],
    [`https://youtube.com/shorts/${VID}?feature=share`, 'shorts'],
    [`https://vimeo.com/${VID}`, 'not-youtube'],
    ['https://evil.example/watch?v=dQw4w9WgXcQ', 'not-youtube'],
    ['https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ', 'not-youtube'],
    ['javascript:alert(1)', 'invalid-url'],
    ['ftp://youtube.com/watch?v=dQw4w9WgXcQ', 'invalid-url'],
    ['https://www.youtube.com/watch?v=short', 'invalid-url'],
    ['https://www.youtube.com/watch', 'invalid-url'],
    ['https://www.youtube.com/playlist', 'invalid-url'],
    ['https://www.youtube.com/feed/trending', 'unsupported-url'],
    ['https://www.youtube.com/user/someone', 'unsupported-url'],
    [`https://www.youtube.com/playlist?list=RD${VID}`, 'unsupported-playlist'],
    ['https://www.youtube.com/playlist?list=WL', 'invalid-url'],
    ['https://www.youtube.com/playlist?list=LLxxxxxxxxxxxxxxxxxxxxxx', 'unsupported-playlist'],
    ['not a url at all', 'invalid-url'],
    [`https://youtube.com/watch?v=${'x'.repeat(3000)}`, 'invalid-url'],
  ])('rejects %j with %s', (input, code) => expect(parseYouTubeInput(input)).toEqual(error(code)));
});

describe('isRegionBlocked', () => {
  it('blocks when the region is in `blocked`', () =>
    expect(isRegionBlocked({ blocked: ['US', 'BR'] }, 'BR')).toBe(true));
  it('blocks when `allowed` exists and lacks the region', () =>
    expect(isRegionBlocked({ allowed: ['PT'] }, 'BR')).toBe(true));
  it('blocks everyone with an empty `allowed`', () =>
    expect(isRegionBlocked({ allowed: [] }, 'BR')).toBe(true));
  it('allows when `allowed` includes the region (any case)', () =>
    expect(isRegionBlocked({ allowed: ['br', 'PT'] }, 'BR')).toBe(false));
  it('allows when another region is blocked', () =>
    expect(isRegionBlocked({ blocked: ['DE'] }, 'BR')).toBe(false));
  it('allows without restriction', () => expect(isRegionBlocked(undefined, 'BR')).toBe(false));
});

function apiVideo(
  patch: {
    snippet?: ApiVideo['snippet'];
    contentDetails?: ApiVideo['contentDetails'];
    status?: ApiVideo['status'];
  } = {},
): ApiVideo {
  return {
    id: VID,
    snippet: {
      title: 'Galinha Pintadinha',
      channelTitle: 'Galinha Pintadinha',
      liveBroadcastContent: 'none',
      ...patch.snippet,
    },
    contentDetails: { duration: 'PT3M30S', ...patch.contentDetails },
    status: {
      uploadStatus: 'processed',
      privacyStatus: 'public',
      embeddable: true,
      madeForKids: true,
      ...patch.status,
    },
  };
}

describe('availability rules', () => {
  it('accepts a public, embeddable, processed video', () => {
    expect(evaluateVideo(apiVideo(), 'BR')).toEqual({
      id: VID,
      title: 'Galinha Pintadinha',
      channelTitle: 'Galinha Pintadinha',
      duration: 210,
      live: false,
      ok: true,
      madeForKids: true,
    });
  });

  it.each([
    ['private', { status: { privacyStatus: 'private' } }],
    ['not-embeddable', { status: { embeddable: false } }],
    ['not-processed', { status: { uploadStatus: 'rejected' } }],
    ['not-processed', { status: { uploadStatus: 'deleted' } }],
    ['not-processed', { status: { uploadStatus: 'failed' } }],
    ['region-blocked', { contentDetails: { regionRestriction: { blocked: ['BR'] } } }],
    ['region-blocked', { contentDetails: { regionRestriction: { allowed: ['US'] } } }],
    ['age-restricted', { contentDetails: { contentRating: { ytRating: 'ytAgeRestricted' } } }],
    ['upcoming', { snippet: { liveBroadcastContent: 'upcoming' }, contentDetails: { duration: 'P0D' } }],
    ['no-duration', { contentDetails: { duration: 'P0D' } }],
  ] as const)('%s', (reason, patch) => {
    const check = evaluateVideo(apiVideo(patch), 'BR');
    expect(check.ok).toBe(false);
    expect(check.reason).toBe(reason);
  });

  it('accepts an ongoing live stream (uploadStatus "uploaded", duration P0D)', () => {
    const check = evaluateVideo(
      apiVideo({
        snippet: { liveBroadcastContent: 'live' },
        contentDetails: { duration: 'P0D' },
        status: { uploadStatus: 'uploaded' },
      }),
      'BR',
    );
    expect(check).toMatchObject({ ok: true, live: true, duration: 0 });
  });

  it('keeps unlisted videos', () =>
    expect(unavailableReason(apiVideo({ status: { privacyStatus: 'unlisted' } }), 'BR')).toBeNull());

  it('cleans untrusted titles', () => {
    const check = evaluateVideo(apiVideo({ snippet: { title: '  Olá\u0000\n  mundo  ' } }), 'BR');
    expect(check.title).toBe('Olá mundo');
  });
});

/** Fake Data API: answers from a table of handlers keyed by endpoint. */
function fakeApi(
  handlers: Record<string, (params: URLSearchParams) => unknown>,
  calls: string[] = [],
): FetchFn {
  return async (url) => {
    const u = new URL(url);
    const endpoint = u.pathname.split('/').pop() ?? '';
    calls.push(`${endpoint}?${u.searchParams.get('pageToken') ?? ''}`);
    const handler = handlers[endpoint];
    if (!handler) return new Response('{}', { status: 404 });
    const body = handler(u.searchParams);
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

const idOf = (n: number) => `v${String(n).padStart(10, '0')}`;

describe('YouTubeClient', () => {
  it('pages playlists 50 at a time and stops at 200 items (4 units)', async () => {
    const calls: string[] = [];
    const yt = new YouTubeClient({
      apiKey: 'secret-key',
      fetch: fakeApi(
        {
          playlistItems: (p) => {
            const page = Number(p.get('pageToken') ?? 0);
            expect(p.get('maxResults')).toBe('50');
            expect(p.get('key')).toBe('secret-key');
            return {
              items: Array.from({ length: 50 }, (_, i) => ({
                contentDetails: { videoId: idOf(page * 50 + i) },
              })),
              nextPageToken: String(page + 1),
            };
          },
        },
        calls,
      ),
    });
    const ids = await yt.playlistVideoIds(PL);
    expect(ids).toHaveLength(200);
    expect(ids[199]).toBe(idOf(199));
    expect(calls).toHaveLength(4);
    expect(yt.units).toBe(4);
    expect(yt.unitsByEndpoint).toEqual({ playlistItems: 4 });
  });

  it('skips duplicates and invalid ids, and stops at the last page', async () => {
    const yt = new YouTubeClient({
      apiKey: 'k',
      fetch: fakeApi({
        playlistItems: () => ({
          items: [
            { contentDetails: { videoId: VID } },
            { contentDetails: { videoId: VID } },
            { contentDetails: {} },
            { contentDetails: { videoId: 'bad' } },
          ],
        }),
      }),
    });
    expect(await yt.playlistVideoIds(PL)).toEqual([VID]);
    expect(yt.units).toBe(1);
  });

  it('checks videos in batches of 50 and marks missing ids as not-found', async () => {
    const calls: string[] = [];
    const ids = Array.from({ length: 60 }, (_, i) => idOf(i));
    const yt = new YouTubeClient({
      apiKey: 'k',
      fetch: fakeApi(
        {
          videos: (p) => {
            const batch = (p.get('id') ?? '').split(',');
            expect(batch.length).toBeLessThanOrEqual(50);
            expect(p.get('part')).toBe('snippet,contentDetails,status');
            expect(p.get('fields')).toContain('regionRestriction');
            return { items: batch.filter((id) => id !== idOf(7)).map((id) => ({ ...apiVideo(), id })) };
          },
        },
        calls,
      ),
    });
    const checks = await yt.checkVideos([...ids, idOf(1), 'invalid'], 'BR');
    expect(calls).toHaveLength(2);
    expect(checks.size).toBe(60);
    expect(checks.get(idOf(7))).toMatchObject({ ok: false, reason: 'not-found' });
    expect(checks.get(idOf(8))).toMatchObject({ ok: true, duration: 210 });
  });

  it('turns API errors into YouTubeApiError without leaking the key', async () => {
    const yt = new YouTubeClient({
      apiKey: 'super-secret',
      fetch: fakeApi({
        videos: () =>
          new Response(JSON.stringify({ error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } }), {
            status: 403,
          }),
      }),
    });
    const error = await yt.videos([VID]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(YouTubeApiError);
    expect((error as YouTubeApiError).quotaExceeded).toBe(true);
    expect((error as YouTubeApiError).status).toBe(403);
    expect(String((error as Error).message)).not.toContain('super-secret');
  });

  it('reports network failures as status 0', async () => {
    const yt = new YouTubeClient({
      apiKey: 'super-secret',
      fetch: async () => {
        throw new TypeError('fetch failed https://www.googleapis.com/?key=super-secret');
      },
    });
    const error = (await yt.playlistInfo(PL).catch((e: unknown) => e)) as YouTubeApiError;
    expect(error.status).toBe(0);
    expect(error.message).not.toContain('super-secret');
  });

  it('resolves a handle to its uploads playlist', async () => {
    const yt = new YouTubeClient({
      apiKey: 'k',
      fetch: fakeApi({
        channels: (p) => {
          expect(p.get('forHandle')).toBe('@LofiGirl');
          return {
            items: [
              {
                snippet: { title: 'Lofi Girl' },
                contentDetails: { relatedPlaylists: { uploads: 'UUSJ4gkVC6NrvII8umztf0Ow' } },
              },
            ],
          };
        },
      }),
    });
    expect(await yt.channelByHandle('LofiGirl')).toEqual({
      title: 'Lofi Girl',
      uploads: 'UUSJ4gkVC6NrvII8umztf0Ow',
    });
  });
});
