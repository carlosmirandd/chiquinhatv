/**
 * End-to-end tests of the Worker's handlers. Everything the Worker uses is web-standard (Request, Response, URL,
 * crypto.subtle), so it runs on Node: only `fetch` (YouTube, GitHub, grade.json) is replaced by a fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { VERSION, type Env } from './index';

const ORIGIN = 'https://carlosmirandd.github.io';
const VID = 'dQw4w9WgXcQ';
const PL = 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf';
const GRADE_URL = 'https://carlosmirandd.github.io/chiquinhatv/grade.json';

const baseEnv: Env = {
  ALLOWED_ORIGINS: `${ORIGIN},http://localhost:*`,
  GITHUB_REPO: 'owner/repo',
  GRADE_URL,
  REGION: 'BR',
};

const grade = {
  programs: { lofi_radio: { title: 'Rádio Lo-fi', episodes: [{ id: VID, title: 'lofi', live: true }] } },
  channels: [
    {
      id: 'lofi-estudo',
      number: 401,
      name: 'Lo-fi Estudo',
      schedule: [{ program: 'lofi_radio' }],
      fallback: 'lofi_radio',
    },
  ],
};

const ytVideo = (id: string, live = false) => ({
  id,
  snippet: { title: `Vídeo ${id}`, channelTitle: 'Criador', liveBroadcastContent: live ? 'live' : 'none' },
  contentDetails: { duration: live ? 'P0D' : 'PT5M' },
  status: { uploadStatus: live ? 'uploaded' : 'processed', privacyStatus: 'public', embeddable: true },
});

interface Logged {
  url: string;
  method: string;
  body?: string;
}

let calls: Logged[] = [];
let openIssues: unknown[] = [];

/** Fake network: YouTube Data API, GitHub REST and the published grade.json. */
const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const method = init?.method ?? 'GET';
  calls.push({ url: url.toString(), method, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
  if (url.toString() === GRADE_URL) return Response.json(grade);
  if (url.hostname === 'www.googleapis.com') {
    const endpoint = url.pathname.split('/').pop();
    if (endpoint === 'videos') {
      const ids = (url.searchParams.get('id') ?? '').split(',');
      return Response.json({
        items: ids.filter((id) => id !== 'xxxxxxxxxxx').map((id) => ytVideo(id, id === VID)),
      });
    }
    if (endpoint === 'playlists')
      return Response.json({ items: [{ snippet: { title: 'Cantigas', channelTitle: 'Criador' } }] });
    if (endpoint === 'playlistItems')
      return Response.json({ items: [{ contentDetails: { videoId: 'aaaaaaaaaaa' } }] });
  }
  if (url.hostname === 'api.github.com') {
    if (method === 'GET') return Response.json(openIssues);
    if (method === 'POST' && url.pathname.endsWith('/issues'))
      return Response.json({ number: 42, title: '', state: 'open', html_url: '' }, { status: 201 });
    return Response.json({ number: 42, title: '', state: 'open', html_url: '' });
  }
  return new Response('not found', { status: 404 });
});

let ip = 0;
/** Each test gets its own client IP, so the per-IP limiters of one test do not affect another. */
function request(path: string, init: RequestInit & { origin?: string | null; ip?: string } = {}): Request {
  const headers = new Headers(init.headers);
  if (init.origin !== null) headers.set('Origin', init.origin ?? ORIGIN);
  headers.set('CF-Connecting-IP', init.ip ?? `198.51.100.${++ip}`);
  return new Request(`https://chiquinhatv.example.workers.dev${path}`, { ...init, headers });
}

const pending: Promise<unknown>[] = [];
const ctx = {
  waitUntil: (p: Promise<unknown>) => pending.push(p),
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

async function call(req: Request, env: Env = baseEnv): Promise<Response> {
  const res = await worker.fetch(req as Parameters<typeof worker.fetch>[0], env, ctx);
  await Promise.all(pending.splice(0));
  return res;
}

beforeEach(() => {
  calls = [];
  openIssues = [];
  vi.stubGlobal('fetch', fakeFetch);
  // The Worker writes one JSON log line per event; keep the test output quiet.
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('routing and CORS', () => {
  it('answers the health check', async () => {
    const res = await call(request('/', { origin: null }), { ...baseEnv, YOUTUBE_API_KEY: 'k' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      version: VERSION,
      features: { resolve: true, report: false },
    });
  });

  it('serves the clock to an allowed origin, never cached', async () => {
    const before = Date.now();
    const res = await call(request('/time'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(res.headers.get('Vary')).toContain('Origin');
    expect(res.headers.get('Cache-Control')).toContain('no-store');
    const body = (await res.json()) as { now: number };
    expect(body.now).toBeGreaterThanOrEqual(before);
  });

  it('accepts any localhost port in development', async () => {
    const res = await call(request('/time', { origin: 'http://localhost:5199' }));
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5199');
  });

  it('refuses other origins before doing any work', async () => {
    const res = await call(request('/resolve?url=' + VID, { origin: 'https://evil.example' }), {
      ...baseEnv,
      YOUTUBE_API_KEY: 'k',
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'origin-not-allowed' });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('answers preflight requests', async () => {
    const res = await call(
      request('/report', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'POST' } }),
    );
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('POST, OPTIONS');
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type');
  });

  it('returns JSON 404 and 405 errors', async () => {
    const missing = await call(request('/nothing'));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not-found' });
    const wrong = await call(request('/time', { method: 'POST' }));
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get('Allow')).toBe('GET, OPTIONS');
  });

  it('uses the Rate Limiting binding when configured', async () => {
    const env = { ...baseEnv, API_LIMITER: { limit: async () => ({ success: false }) } as RateLimit };
    const res = await call(request('/time'), env);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    expect(await res.json()).toEqual({ error: 'rate-limited' });
  });
});

describe('YouTube routes', () => {
  const env = { ...baseEnv, YOUTUBE_API_KEY: 'yt-key' };

  it('needs the API key', async () => {
    const res = await call(request(`/resolve?url=${VID}`));
    expect(res.status).toBe(501);
    expect(await res.json()).toEqual({ error: 'youtube-not-configured' });
  });

  it.each([
    ['/resolve', 'missing-url'],
    ['/resolve?url=', 'missing-url'],
    [`/resolve?url=${encodeURIComponent(`https://youtube.com/shorts/${VID}`)}`, 'shorts'],
    ['/resolve?url=https%3A%2F%2Fvimeo.com%2F1', 'not-youtube'],
    ['/videos', 'missing-ids'],
    ['/videos?ids=nope', 'invalid-ids'],
  ])('validates %s', async (path, error) => {
    const res = await call(request(path), env);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error });
    expect(calls).toHaveLength(0);
  });

  it('resolves a playlist URL, then serves it from cache', async () => {
    const url = encodeURIComponent(`https://www.youtube.com/playlist?list=${PL}`);
    const first = await call(request(`/resolve?url=${url}`), env);
    expect(first.status).toBe(200);
    expect(first.headers.get('X-Cache')).toBe('MISS');
    expect(await first.json()).toEqual({
      kind: 'playlist',
      id: PL,
      title: 'Cantigas',
      channelTitle: 'Criador',
      videos: [
        { id: 'aaaaaaaaaaa', title: 'Vídeo aaaaaaaaaaa', duration: 300, ok: true, channelTitle: 'Criador' },
      ],
    });
    expect(
      calls.every((c) => !c.url.includes('yt-key') || c.url.startsWith('https://www.googleapis.com/')),
    ).toBe(true);

    calls = [];
    // Another URL form of the same playlist hits the same cache entry.
    const second = await call(request(`/resolve?url=${PL}`), env);
    expect(second.headers.get('X-Cache')).toBe('HIT');
    expect(second.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(calls).toHaveLength(0);
  });

  it('answers /videos in request order with unknown ids marked', async () => {
    const res = await call(request(`/videos?ids=xxxxxxxxxxx,${VID}`), env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      videos: [
        { id: 'xxxxxxxxxxx', title: '', duration: 0, ok: false, reason: 'not-found' },
        { id: VID, title: `Vídeo ${VID}`, duration: 0, live: true, ok: true, channelTitle: 'Criador' },
      ],
    });
  });

  it('maps an unknown video to 404', async () => {
    const res = await call(request('/resolve?url=xxxxxxxxxxx'), env);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'video-not-found' });
  });
});

describe('POST /report', () => {
  const env = { ...baseEnv, GITHUB_TOKEN: 'gh-token' };
  const body = (data: unknown) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const valid = {
    channelId: 'lofi-estudo',
    programId: 'lofi_radio',
    videoId: VID,
    kind: 'broken',
    note: 'parou, me liga 11 98765-4321',
  };

  it('is 501 when GitHub is not configured', async () => {
    const res = await call(request('/report', body(valid)));
    expect(res.status).toBe(501);
    expect(await res.json()).toEqual({ error: 'reports-not-configured' });
  });

  it('validates the request', async () => {
    expect((await call(request('/report', { method: 'POST', body: '{}' }), env)).status).toBe(415);
    const badJson = await call(
      request('/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' }),
      env,
    );
    expect(await badJson.json()).toEqual({ error: 'invalid-json' });
    const badKind = await call(request('/report', body({ ...valid, kind: 'spam' })), env);
    expect(badKind.status).toBe(400);
    expect(await badKind.json()).toEqual({ error: 'invalid-kind' });
    const big = await call(request('/report', body({ ...valid, note: 'x'.repeat(5000) })), env);
    expect(big.status).toBe(413);
  });

  it('refuses channels that are not in the published grade', async () => {
    const res = await call(request('/report', body({ ...valid, channelId: 'canal-inventado' })), env);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'unknown-channel' });
  });

  it('opens a sanitized issue without any personal data', async () => {
    const res = await call(request('/report', { ...body(valid), ip: '203.0.113.99' }), env);
    expect(res.status).toBe(204);
    const created = calls.find((c) => c.method === 'POST' && c.url.endsWith('/repos/owner/repo/issues'));
    expect(created).toBeDefined();
    const issue = JSON.parse(created?.body ?? '{}') as { title: string; body: string; labels: string[] };
    expect(issue.labels).toEqual(['relato']);
    expect(issue.title).toBe(`Relato: Vídeo não toca — canal 401 · Lo-fi Estudo (vídeo ${VID})`);
    expect(issue.body).toContain('(número removido)');
    expect(issue.body).not.toContain('98765');
    expect(issue.body).not.toContain('203.0.113.99');
  });

  it('comments on the open issue about the same problem', async () => {
    openIssues = [
      {
        number: 5,
        title: 'x',
        state: 'open',
        html_url: '',
        body: `<!-- chiquinhatv:report broken:lofi-estudo:${VID} -->`,
      },
    ];
    const res = await call(request('/report', body(valid)), env);
    expect(res.status).toBe(204);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/issues/5/comments'))).toBe(true);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/issues'))).toBe(false);
  });

  it('allows 5 reports per hour per IP', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++)
      statuses.push((await call(request('/report', { ...body(valid), ip: '192.0.2.200' }), env)).status);
    expect(statuses).toEqual([204, 204, 204, 204, 204, 429]);
  });

  it('reports GitHub failures as 502', async () => {
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) =>
      String(input).startsWith('https://api.github.com')
        ? Response.json({ message: 'Bad credentials' }, { status: 401 })
        : fakeFetch(input, init),
    );
    const res = await call(request('/report', body(valid)), env);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'report-failed' });
  });
});

describe('scheduled revalidation', () => {
  const controller = {
    scheduledTime: Date.parse('2026-12-07T09:00:00Z'),
    cron: '0 9 * * MON',
    noRetry: () => {},
  };

  it('does nothing without GRADE_URL or the API key', async () => {
    await worker.scheduled(controller, { ...baseEnv, GRADE_URL: undefined });
    expect(calls).toHaveLength(0);
  });

  it('downloads the grade, checks its videos and opens the issue when one broke', async () => {
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://www.googleapis.com/')) {
        calls.push({ url, method: 'GET' });
        // The 24/7 stream ended: the id is now a regular video.
        return Response.json({ items: [ytVideo(VID, false)] });
      }
      return fakeFetch(input, init);
    });
    await worker.scheduled(controller, { ...baseEnv, YOUTUBE_API_KEY: 'k', GITHUB_TOKEN: 't' });
    const created = calls.find((c) => c.method === 'POST' && c.url.endsWith('/issues'));
    const issue = JSON.parse(created?.body ?? '{}') as { title: string; labels: string[]; body: string };
    expect(issue.title).toBe('Vídeos indisponíveis na grade');
    expect(issue.labels).toEqual(['grade']);
    expect(issue.body).toContain('A transmissão ao vivo acabou');
  });
});
