import { describe, expect, it } from 'vitest';
import {
  ApiFailure,
  lookupVideos,
  maxResolveUnits,
  maxVideosUnits,
  parseIdList,
  refCacheKey,
  resolveRef,
  toResolvedVideo,
} from './api';
import { YouTubeClient, type ApiVideo, type FetchFn } from './youtube';

const VID = 'dQw4w9WgXcQ';
const PL = 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf';
const id = (n: number) => `v${String(n).padStart(10, '0')}`;

const apiVideo = (videoId: string, patch: Partial<ApiVideo['status']> = {}): ApiVideo => ({
  id: videoId,
  snippet: { title: `Título ${videoId}`, channelTitle: 'Criador', liveBroadcastContent: 'none' },
  contentDetails: { duration: 'PT10M' },
  status: { uploadStatus: 'processed', privacyStatus: 'public', embeddable: true, ...patch },
});

interface FakeYouTube {
  playlists?: Record<string, { title: string; channelTitle: string; items: string[] } | 'forbidden'>;
  videos?: ApiVideo[];
}

function client(data: FakeYouTube): YouTubeClient {
  const fetch: FetchFn = async (url) => {
    const u = new URL(url);
    const endpoint = u.pathname.split('/').pop();
    const p = u.searchParams;
    if (endpoint === 'playlists') {
      const pl = data.playlists?.[p.get('id') ?? ''];
      return Response.json({
        items:
          pl && pl !== 'forbidden'
            ? [{ snippet: { title: pl.title, channelTitle: pl.channelTitle } }]
            : pl
              ? [{ snippet: { title: 'Privada', channelTitle: 'x' } }]
              : [],
      });
    }
    if (endpoint === 'playlistItems') {
      const pl = data.playlists?.[p.get('playlistId') ?? ''];
      if (pl === 'forbidden')
        return Response.json(
          { error: { errors: [{ reason: 'playlistItemsNotAccessible' }] } },
          { status: 403 },
        );
      if (!pl) return Response.json({ error: { errors: [{ reason: 'playlistNotFound' }] } }, { status: 404 });
      const start = Number(p.get('pageToken') ?? 0);
      const items = pl.items.slice(start, start + 50).map((videoId) => ({ contentDetails: { videoId } }));
      return Response.json({
        items,
        ...(start + 50 < pl.items.length ? { nextPageToken: String(start + 50) } : {}),
      });
    }
    if (endpoint === 'videos') {
      const ids = (p.get('id') ?? '').split(',');
      return Response.json({ items: (data.videos ?? []).filter((v) => ids.includes(v.id)) });
    }
    if (endpoint === 'channels') {
      return Response.json({
        items:
          p.get('forHandle') === '@Criador'
            ? [
                {
                  snippet: { title: 'Criador' },
                  contentDetails: { relatedPlaylists: { uploads: 'UU' + 'x'.repeat(22) } },
                },
              ]
            : [],
      });
    }
    return new Response('{}', { status: 404 });
  };
  return new YouTubeClient({ apiKey: 'k', fetch });
}

describe('parseIdList', () => {
  it('splits, trims and deduplicates', () => {
    expect(parseIdList(` ${VID}, ${id(1)},${VID},`)).toEqual({ ok: true, ids: [VID, id(1)] });
  });

  it.each([
    [null, 'missing-ids'],
    ['', 'missing-ids'],
    [' , ', 'missing-ids'],
    [`${VID},nope`, 'invalid-ids'],
    [Array.from({ length: 51 }, (_, i) => id(i)).join(','), 'too-many-ids'],
    ['x'.repeat(5000), 'too-many-ids'],
  ])('rejects %j', (raw, error) => expect(parseIdList(raw)).toEqual({ ok: false, error }));

  it('accepts exactly 50 ids', () => {
    const ids = Array.from({ length: 50 }, (_, i) => id(i));
    expect(parseIdList(ids.join(','))).toEqual({ ok: true, ids });
  });
});

describe('toResolvedVideo', () => {
  it('omits optional fields that do not apply', () => {
    expect(
      toResolvedVideo({ id: VID, title: 't', channelTitle: '', duration: 60, live: false, ok: true }),
    ).toEqual({
      id: VID,
      title: 't',
      duration: 60,
      ok: true,
    });
    expect(
      toResolvedVideo({
        id: VID,
        title: '',
        channelTitle: 'c',
        duration: 0,
        live: true,
        ok: false,
        reason: 'region-blocked',
      }),
    ).toEqual({
      id: VID,
      title: '',
      duration: 0,
      live: true,
      ok: false,
      reason: 'region-blocked',
      channelTitle: 'c',
    });
  });
});

describe('refCacheKey', () => {
  it('shares one key between URLs of the same playlist and lowercases handles', () => {
    expect(refCacheKey({ kind: 'playlist', id: PL })).toBe(`playlist:${PL}`);
    expect(refCacheKey({ kind: 'handle', handle: '@LofiGirl' })).toBe('handle:@lofigirl');
  });
});

describe('resolveRef', () => {
  it('resolves a playlist with every video and its availability, in order (≤ 200)', async () => {
    const items = Array.from({ length: 230 }, (_, i) => id(i));
    const yt = client({
      playlists: { [PL]: { title: 'Cantigas', channelTitle: 'Criador', items } },
      videos: items
        .filter((v) => v !== id(3))
        .map((v) => apiVideo(v, v === id(5) ? { embeddable: false } : {})),
    });
    const res = await resolveRef(yt, { kind: 'playlist', id: PL }, 'BR');
    expect(res).toMatchObject({ kind: 'playlist', id: PL, title: 'Cantigas', channelTitle: 'Criador' });
    expect(res.videos).toHaveLength(200);
    expect(res.videos[0]).toEqual({
      id: id(0),
      title: `Título ${id(0)}`,
      duration: 600,
      ok: true,
      channelTitle: 'Criador',
    });
    expect(res.videos[3]).toMatchObject({ ok: false, reason: 'not-found' });
    expect(res.videos[5]).toMatchObject({ ok: false, reason: 'not-embeddable' });
    // 1 (playlists) + 4 (playlistItems) + 4 (videos)
    expect(yt.units).toBe(9);
  });

  it('resolves a single video', async () => {
    const res = await resolveRef(client({ videos: [apiVideo(VID)] }), { kind: 'video', id: VID }, 'BR');
    expect(res).toEqual({
      kind: 'video',
      id: VID,
      title: `Título ${VID}`,
      channelTitle: 'Criador',
      videos: [{ id: VID, title: `Título ${VID}`, duration: 600, ok: true, channelTitle: 'Criador' }],
    });
  });

  it('resolves a handle through the uploads playlist', async () => {
    const uploads = 'UU' + 'x'.repeat(22);
    const yt = client({
      playlists: { [uploads]: { title: 'Uploads from Criador', channelTitle: 'Criador', items: [VID] } },
      videos: [apiVideo(VID)],
    });
    const res = await resolveRef(yt, { kind: 'handle', handle: '@Criador' }, 'BR');
    expect(res).toMatchObject({
      kind: 'playlist',
      id: uploads,
      title: 'Criador',
      videos: [{ id: VID, ok: true }],
    });
  });

  it.each([
    [{ kind: 'video', id: VID } as const, {}, 'video-not-found', 404],
    [{ kind: 'playlist', id: PL } as const, {}, 'playlist-not-found', 404],
    [
      { kind: 'playlist', id: PL } as const,
      { playlists: { [PL]: 'forbidden' as const } },
      'playlist-private',
      403,
    ],
    [{ kind: 'handle', handle: '@Ninguem' } as const, {}, 'channel-not-found', 404],
  ])('maps %j to %s', async (ref, data, code, status) => {
    const error = await resolveRef(client(data), ref, 'BR').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiFailure);
    expect(error).toMatchObject({ code, status });
  });

  it('returns an empty list for an empty playlist', async () => {
    const res = await resolveRef(
      client({ playlists: { [PL]: { title: 'Vazia', channelTitle: 'c', items: [] } } }),
      { kind: 'playlist', id: PL },
      'BR',
    );
    expect(res.videos).toEqual([]);
  });
});

describe('lookupVideos', () => {
  it('answers every requested id in order, unknown ids included', async () => {
    const res = await lookupVideos(client({ videos: [apiVideo(id(2))] }), [id(1), id(2)], 'BR');
    expect(res.videos.map((v) => [v.id, v.ok, v.reason])).toEqual([
      [id(1), false, 'not-found'],
      [id(2), true, undefined],
    ]);
  });
});

describe('worst-case quota cost (reserved from the daily budget before calling YouTube)', () => {
  it('is 1 unit for a video or up to 50 ids, 9 for a playlist or a channel', () => {
    expect(maxResolveUnits({ kind: 'video', id: VID })).toBe(1);
    expect(maxResolveUnits({ kind: 'playlist', id: PL })).toBe(9);
    expect(maxResolveUnits({ kind: 'handle', handle: '@Criador' })).toBe(9);
    expect(maxVideosUnits([VID])).toBe(1);
    expect(maxVideosUnits(Array.from({ length: 50 }, (_, i) => id(i)))).toBe(1);
  });

  it('is never below what the call really spends', async () => {
    const items = Array.from({ length: 250 }, (_, i) => id(i));
    const youtube = client({
      playlists: { [PL]: { title: 'Longa', channelTitle: 'Criador', items } },
      videos: items.map((v) => apiVideo(v)),
    });
    await resolveRef(youtube, { kind: 'playlist', id: PL }, 'BR');
    expect(youtube.units).toBe(maxResolveUnits({ kind: 'playlist', id: PL }));
  });
});
