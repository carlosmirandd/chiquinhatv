/**
 * End-to-end tests of the Worker's handlers. Everything the Worker uses is web-standard (Request, Response, URL,
 * crypto.subtle), so it runs on Node: only `fetch` (YouTube, GitHub, grade.json) is replaced by a fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { VERSION, type Env } from './index';
import { MapStorage, QuotaCounter } from './quota';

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
/** GitHub Actions as seen by the weekly refresh: newest successful Deploy and the workflow state. */
let actions: { lastSuccess: string | null; state: string; status?: number } = {
  lastSuccess: null,
  state: 'active',
};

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
  if (url.hostname === 'api.github.com' && url.pathname.includes('/actions/')) {
    if (actions.status)
      return Response.json({ message: 'Resource not accessible' }, { status: actions.status });
    if (url.pathname.endsWith('/runs')) {
      const runs = actions.lastSuccess
        ? [{ id: 1, created_at: actions.lastSuccess, conclusion: 'success' }]
        : [];
      return Response.json({ total_count: runs.length, workflow_runs: runs });
    }
    if (method === 'GET') return Response.json({ id: 9, state: actions.state });
    return new Response(null, { status: 204 });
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
  actions = { lastSuccess: null, state: 'active' };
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

  it('answers a cached /videos in the order of the new request', async () => {
    const [a, b] = ['o1aaaaaaaaa', 'o1bbbbbbbbb'];
    const first = await call(request(`/videos?ids=${a},${b}`), env);
    expect(first.headers.get('X-Cache')).toBe('MISS');
    expect(((await first.json()) as { videos: { id: string }[] }).videos.map((v) => v.id)).toEqual([a, b]);
    const second = await call(request(`/videos?ids=${b},${a}`), env);
    expect(second.headers.get('X-Cache')).toBe('HIT');
    expect(((await second.json()) as { videos: { id: string }[] }).videos.map((v) => v.id)).toEqual([b, a]);
  });

  it('limits an IPv6 client by its /64, not by each of its addresses', async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 25; i++) {
      const res = await call(
        request(`/videos?ids=w1${String(i).padStart(9, '0')}`, {
          ip: `2001:db8:1234:5678::${i.toString(16)}`,
        }),
        env,
      );
      statuses.push(res.status);
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(20);
    expect(statuses.slice(20)).toEqual([429, 429, 429, 429, 429]);
    expect(calls.filter((c) => c.url.startsWith('https://www.googleapis.com/'))).toHaveLength(20);
  });
});

describe('daily YouTube quota budget', () => {
  /** A QUOTA binding backed by a real QuotaCounter (one per test, like a fresh day). */
  function quotaBinding(): DurableObjectNamespace {
    const counter = new QuotaCounter({ storage: new MapStorage() });
    return {
      idFromName: (name: string) => ({ name }),
      get: () => ({
        fetch: (input: RequestInfo | URL, init?: RequestInit) => counter.fetch(new Request(input, init)),
      }),
    } as unknown as DurableObjectNamespace;
  }
  const youtubeCalls = () => calls.filter((c) => c.url.startsWith('https://www.googleapis.com/')).length;
  const vid = (prefix: string, n: number) => `${prefix}${String(n).padStart(11 - prefix.length, '0')}`;

  it('stops spending quota for everyone once the daily budget is used, but keeps serving the cache', async () => {
    const env = { ...baseEnv, YOUTUBE_API_KEY: 'yt-key', YOUTUBE_DAILY_BUDGET: '10', QUOTA: quotaBinding() };
    for (let i = 0; i < 10; i++)
      expect((await call(request(`/videos?ids=${vid('b1', i)}`), env)).status).toBe(200);
    const refused = await call(request(`/videos?ids=${vid('b1', 99)}`), env);
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: 'quota-exceeded' });
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(refused.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(youtubeCalls()).toBe(10);
    const cached = await call(request(`/videos?ids=${vid('b1', 3)}`), env);
    expect(cached.status).toBe(200);
    expect(cached.headers.get('X-Cache')).toBe('HIT');
  });

  it('charges a playlist its worst case first and refunds what it did not spend', async () => {
    // Each resolve reserves 9 units and spends 3 (playlists + playlistItems + videos): two fit in 12 units.
    const env = { ...baseEnv, YOUTUBE_API_KEY: 'yt-key', YOUTUBE_DAILY_BUDGET: '12', QUOTA: quotaBinding() };
    for (const letter of ['c', 'd'])
      expect((await call(request(`/resolve?url=PL${letter.repeat(32)}`), env)).status).toBe(200);
    expect(youtubeCalls()).toBe(6);
  });

  it('keeps one client (IP or IPv6 /64) from taking the whole budget', async () => {
    // Noon in California: the refusal lasts until the quota resets, far more than the per-minute limiter's 60 s.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T20:00:00Z'));
    try {
      const env = {
        ...baseEnv,
        YOUTUBE_API_KEY: 'yt-key',
        YOUTUBE_DAILY_BUDGET_PER_IP: '3',
        QUOTA: quotaBinding(),
      };
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++)
        statuses.push(
          (await call(request(`/videos?ids=${vid('b2', i)}`, { ip: '2001:db8:9::1' }), env)).status,
        );
      expect(statuses).toEqual([200, 200, 200, 429]);
      const sameBlock = await call(request(`/videos?ids=${vid('b2', 10)}`, { ip: '2001:db8:9::2' }), env);
      expect(sameBlock.status).toBe(429);
      expect(await sameBlock.json()).toEqual({ error: 'rate-limited' });
      expect(Number(sameBlock.headers.get('Retry-After'))).toBe(12 * 3600);
      expect((await call(request(`/videos?ids=${vid('b2', 11)}`), env)).status).toBe(200);
      expect(youtubeCalls()).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to a per-isolate budget when the Durable Object fails', async () => {
    const broken = {
      idFromName: () => ({}),
      get: () => ({
        fetch: async () => {
          throw new Error('Durable Object unavailable');
        },
      }),
    } as unknown as DurableObjectNamespace;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await call(request(`/videos?ids=${vid('b3', 1)}`), {
      ...baseEnv,
      YOUTUBE_API_KEY: 'k',
      QUOTA: broken,
    });
    expect(res.status).toBe(200);
    expect(log.mock.calls.some(([line]) => String(line).includes('quota-budget-error'))).toBe(true);
  });
});

describe('browser requests without Origin', () => {
  const env = { ...baseEnv, YOUTUBE_API_KEY: 'yt-key' };
  const noCors = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'image' };

  it('refuses what another site makes its visitors load (<img>, <script>, links) before spending quota', async () => {
    for (const path of ['/videos?ids=n1aaaaaaaaa', '/resolve?url=n1bbbbbbbbb']) {
      const res = await call(request(path, { origin: null, headers: noCors }), env);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'origin-not-allowed' });
    }
    const nav = await call(
      request('/videos?ids=n1ccccccccc', {
        origin: null,
        headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' },
      }),
      env,
    );
    expect(nav.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it('still serves curl, the address bar, same-origin pages and the clock', async () => {
    expect((await call(request('/videos?ids=n2aaaaaaaaa', { origin: null }), env)).status).toBe(200);
    const typed = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate' };
    expect(
      (await call(request('/videos?ids=n2bbbbbbbbb', { origin: null, headers: typed }), env)).status,
    ).toBe(200);
    const same = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors' };
    expect(
      (await call(request('/videos?ids=n2ccccccccc', { origin: null, headers: same }), env)).status,
    ).toBe(200);
    expect((await call(request('/time', { origin: null, headers: noCors }), env)).status).toBe(200);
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

  it('stops reading a body without Content-Length as soon as it passes 4 KB', async () => {
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= 8 * 1024 * 1024) return controller.close();
        pulled += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const res = await call(
      request('/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        duplex: 'half',
      } as RequestInit),
      env,
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload-too-large' });
    expect(pulled).toBeLessThanOrEqual(256 * 1024);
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

  it('counts every address of one IPv6 /64 as the same client', async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 6; i++)
      statuses.push(
        (await call(request('/report', { ...body(valid), ip: `2001:db8:aaaa:bbbb::${i}` }), env)).status,
      );
    expect(statuses).toEqual([204, 204, 204, 204, 204, 429]);
    expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/issues'))).toHaveLength(5);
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

  const dispatches = () => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/dispatches'));

  it('starts the Deploy workflow when no deploy succeeded in the last week', async () => {
    actions = { lastSuccess: '2026-11-23T10:03:00Z', state: 'active' };
    await worker.scheduled(controller, { ...baseEnv, GRADE_URL: undefined, GITHUB_TOKEN: 't' });
    expect(dispatches()).toHaveLength(1);
    expect(dispatches()[0]?.url).toBe(
      'https://api.github.com/repos/owner/repo/actions/workflows/deploy.yml/dispatches',
    );
    expect(JSON.parse(dispatches()[0]?.body ?? '{}')).toEqual({ ref: 'main' });
  });

  it('leaves a healthy weekly Deploy alone', async () => {
    actions = { lastSuccess: '2026-11-30T10:03:00Z', state: 'active' };
    await worker.scheduled(controller, { ...baseEnv, GRADE_URL: undefined, GITHUB_TOKEN: 't' });
    expect(dispatches()).toHaveLength(0);
  });

  it('still revalidates when GitHub refuses the dispatch (best effort)', async () => {
    actions = { lastSuccess: null, state: 'active', status: 403 };
    await worker.scheduled(controller, { ...baseEnv, YOUTUBE_API_KEY: 'k', GITHUB_TOKEN: 't' });
    expect(calls.some((c) => c.url.startsWith('https://www.googleapis.com/'))).toBe(true);
  });

  it('starts Deploy even when the revalidation fails, and still reports the failure', async () => {
    await expect(
      worker.scheduled(controller, {
        ...baseEnv,
        GRADE_URL: 'https://example.invalid/grade.json',
        YOUTUBE_API_KEY: 'k',
        GITHUB_TOKEN: 't',
      }),
    ).rejects.toThrow('GRADE_URL');
    expect(dispatches()).toHaveLength(1);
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
