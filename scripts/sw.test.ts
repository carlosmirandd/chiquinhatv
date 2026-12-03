/**
 * public/sw.js run in a sandbox with an in-memory CacheStorage, a scripted network and a movable clock.
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const SOURCE = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const DAY_MS = 86_400_000;

const PROD = 'https://ana.github.io/chiquinhatv/';
const BETA = 'https://ana.github.io/chiquinhatv-beta/';
const USER_SITE = 'https://ana.github.io/';

type Fetch = (input: unknown, init?: unknown) => Promise<Response>;
const urlOf = (input: unknown) => (typeof input === 'string' ? input : (input as { url: string }).url);

class FakeCache {
  readonly entries = new Map<string, Response>();
  constructor(private readonly fetcher: Fetch) {}
  async match(request: unknown, opts?: { ignoreSearch?: boolean }) {
    const key = urlOf(request);
    const hit = this.entries.get(key) ?? (opts?.ignoreSearch ? this.entries.get(key.split('?')[0]!) : undefined);
    return hit?.clone();
  }
  async put(request: unknown, response: Response) {
    this.entries.set(urlOf(request), response);
  }
  async add(request: unknown) {
    const response = await this.fetcher(request);
    if (!response.ok) throw new TypeError('bad response');
    await this.put(request, response);
  }
  async delete(request: unknown) {
    return this.entries.delete(urlOf(request));
  }
}

class FakeCacheStorage {
  readonly map = new Map<string, FakeCache>();
  constructor(private readonly fetcher: Fetch) {}
  async open(name: string) {
    let cache = this.map.get(name);
    if (!cache) this.map.set(name, (cache = new FakeCache(this.fetcher)));
    return cache;
  }
  async keys() {
    return [...this.map.keys()];
  }
  async delete(name: string) {
    return this.map.delete(name);
  }
}

/** One device: shared CacheStorage, network and clock for every worker installed on the origin. */
function device() {
  const env = {
    online: true,
    /** Days added to the real clock. */
    shiftDays: 0,
    /** When the grade.json the server answers with was generated. */
    generatedAt: new Date(Date.now() - DAY_MS).toISOString(),
    storage: undefined as unknown as FakeCacheStorage,
  };
  const network: Fetch = async (input) => {
    if (!env.online) throw new TypeError('Failed to fetch');
    const url = urlOf(input).split('?')[0]!;
    if (url.endsWith('/grade.json')) {
      return new Response(JSON.stringify({ version: 1, generatedAt: env.generatedAt, programs: {}, channels: [] }), {
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith('/')) return new Response('<!doctype html><html><head></head><body>app</body></html>');
    return new Response('file');
  };
  env.storage = new FakeCacheStorage(network);
  class ShiftedDate extends Date {
    static override now() {
      return Date.now() + env.shiftDays * DAY_MS;
    }
  }

  function worker(scope: string, version: string) {
    const listeners = new Map<string, ((event: unknown) => void)[]>();
    const sandbox: Record<string, unknown> = {
      registration: { scope },
      location: new URL(scope),
      clients: { claim: async () => undefined, matchAll: async () => [] },
      skipWaiting: () => undefined,
      addEventListener: (type: string, fn: (event: unknown) => void) =>
        listeners.set(type, [...(listeners.get(type) ?? []), fn]),
      caches: env.storage,
      fetch: network,
      Request,
      Response,
      Headers,
      URL,
      Date: ShiftedDate,
      setTimeout,
      clearTimeout,
      console,
    };
    sandbox.self = sandbox;
    runInNewContext(SOURCE.replace(/__BUILD_VERSION__/g, version), sandbox);

    const dispatch = (type: string, event: object) => {
      for (const fn of listeners.get(type) ?? []) fn(event);
    };
    return {
      async lifecycle(type: 'install' | 'activate') {
        const pending: Promise<unknown>[] = [];
        dispatch(type, { waitUntil: (p: Promise<unknown>) => pending.push(p) });
        await Promise.all(pending);
      },
      async install() {
        await this.lifecycle('install');
        await this.lifecycle('activate');
      },
      /** What the worker answers for a same-origin GET (undefined = left to the network). */
      async fetch(path: string): Promise<Response | undefined> {
        let response: Promise<Response> | undefined;
        dispatch('fetch', {
          request: new Request(new URL(path, scope)),
          waitUntil: () => undefined,
          respondWith: (p: Promise<Response>) => (response = Promise.resolve(p)),
        });
        return response;
      },
    };
  }
  return { env, worker };
}

describe('service worker: grade.json (YouTube API data) is never kept or served past 30 days', () => {
  it('serves the cached copy offline while it is fresh, then deletes it', async () => {
    const { env, worker } = device();
    const sw = worker(PROD, 'v1');
    await sw.install();
    const generatedAt = env.generatedAt;

    env.online = false;
    env.shiftDays = 10;
    const cached = await sw.fetch('grade.json?t=1');
    expect(((await cached!.json()) as { generatedAt: string }).generatedAt).toBe(generatedAt);

    env.shiftDays = 30;
    await expect(sw.fetch('grade.json')).rejects.toThrow('Failed to fetch');
    // Deleted, not just hidden: it is gone even if the clock goes back.
    env.shiftDays = 0;
    await expect(sw.fetch('grade.json')).rejects.toThrow('Failed to fetch');
  });

  it('does not store a grade.json that is already too old', async () => {
    const { env, worker } = device();
    env.generatedAt = new Date(Date.now() - 31 * DAY_MS).toISOString();
    const sw = worker(PROD, 'v1');
    await sw.install();
    // Online, the page still gets what the server has…
    expect((await sw.fetch('grade.json'))!.ok).toBe(true);
    // …but the device keeps no copy of it.
    env.online = false;
    await expect(sw.fetch('grade.json')).rejects.toThrow('Failed to fetch');
  });

  it('purges an expired copy when a new version activates', async () => {
    const { env, worker } = device();
    const v2 = worker(PROD, 'v2');
    await v2.lifecycle('install');
    env.shiftDays = 40; // the new version waited a long time before it took over
    await v2.lifecycle('activate');
    env.shiftDays = 0;
    env.online = false;
    await expect(v2.fetch('grade.json')).rejects.toThrow('Failed to fetch');
  });
});

describe('service worker: cache names belong to one deployment', () => {
  it('leaves the caches of other deployments on the same origin alone', async () => {
    const { env, worker } = device();
    const prod = worker(PROD, '1.0.0-aaaa');
    await prod.install();
    const prodCaches = await env.storage.keys();
    expect(prodCaches).toHaveLength(3);

    await worker(BETA, '1.1.0-bbbb').install();
    await worker(USER_SITE, '0.9.0-cccc').install();
    expect(await env.storage.keys()).toEqual(expect.arrayContaining(prodCaches));
    expect(await env.storage.keys()).toHaveLength(9);

    env.online = false;
    expect((await prod.fetch('grade.json'))!.ok).toBe(true);
  });

  it('still deletes its own older versions and the unscoped caches of older workers', async () => {
    const { env, worker } = device();
    await env.storage.open('chiquinhatv-runtime-0.9.0-legacy');
    await env.storage.open('chiquinhatv-shell-0.9.0-legacy');
    await env.storage.open('other-app-cache');

    await worker(PROD, '1.0.0-aaaa').install();
    const v1 = (await env.storage.keys()).filter((n) => !n.includes('legacy') && n !== 'other-app-cache');
    await worker(PROD, '1.0.1-bbbb').install();

    const names = await env.storage.keys();
    expect(names).not.toContain('chiquinhatv-runtime-0.9.0-legacy');
    expect(names).not.toContain('chiquinhatv-shell-0.9.0-legacy');
    for (const n of v1) expect(names).not.toContain(n);
    expect(names).toContain('other-app-cache');
    expect(names).toHaveLength(4);
  });
});
