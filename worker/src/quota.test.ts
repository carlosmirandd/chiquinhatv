import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CLIENT_DAILY_UNITS,
  DEFAULT_DAILY_UNITS,
  DurableQuotaStore,
  MapStorage,
  MemoryQuotaStore,
  QuotaCounter,
  applyQuotaOp,
  quotaDay,
  quotaLimits,
  type QuotaLimits,
} from './quota';

const limits: QuotaLimits = { daily: 20, perClient: 10 };
const DAY = '2026-12-07';

describe('quotaDay', () => {
  it('follows the Pacific calendar, when the YouTube quota resets', () => {
    // Winter (PST, UTC-8).
    expect(quotaDay(Date.parse('2026-12-07T07:59:59Z'))).toEqual({ day: '2026-12-06', secondsLeft: 1 });
    expect(quotaDay(Date.parse('2026-12-07T08:00:00Z'))).toEqual({ day: '2026-12-07', secondsLeft: 86_400 });
    // Summer (PDT, UTC-7).
    expect(quotaDay(Date.parse('2026-07-01T06:59:30Z'))).toEqual({ day: '2026-06-30', secondsLeft: 30 });
    expect(quotaDay(Date.parse('2026-07-01T07:00:00Z')).day).toBe('2026-07-01');
  });
});

describe('quotaLimits', () => {
  it('uses safe defaults that leave room for the cron and the deploy', () => {
    expect(quotaLimits({})).toEqual({ daily: DEFAULT_DAILY_UNITS, perClient: DEFAULT_CLIENT_DAILY_UNITS });
    expect(DEFAULT_DAILY_UNITS).toBeLessThanOrEqual(8000);
  });

  it('reads positive integers from the vars and ignores anything else', () => {
    expect(quotaLimits({ YOUTUBE_DAILY_BUDGET: '900000', YOUTUBE_DAILY_BUDGET_PER_IP: ' 50 ' })).toEqual({
      daily: 900_000,
      perClient: 50,
    });
    expect(quotaLimits({ YOUTUBE_DAILY_BUDGET: '-1', YOUTUBE_DAILY_BUDGET_PER_IP: 'lots' })).toEqual({
      daily: DEFAULT_DAILY_UNITS,
      perClient: DEFAULT_CLIENT_DAILY_UNITS,
    });
  });
});

describe('applyQuotaOp', () => {
  it('reserves worst-case units per client and for everyone, refusing what does not fit', async () => {
    const storage = new MapStorage();
    const reserve = (client: string, units: number) =>
      applyQuotaOp(storage, { op: 'reserve', day: DAY, client, units, limits });
    expect(await reserve('a', 9)).toEqual({ ok: true, remaining: 11 });
    expect(await reserve('a', 9)).toEqual({ ok: false, scope: 'client', remaining: 1 });
    expect(await reserve('a', 1)).toEqual({ ok: true, remaining: 10 });
    expect(await reserve('b', 9)).toEqual({ ok: true, remaining: 1 });
    expect(await reserve('c', 9)).toEqual({ ok: false, scope: 'daily', remaining: 1 });
    expect(await reserve('c', 1)).toEqual({ ok: true, remaining: 0 });
    expect(await reserve('d', 1)).toEqual({ ok: false, scope: 'daily', remaining: 0 });
  });

  it('gives back what a call did not spend', async () => {
    const storage = new MapStorage();
    await applyQuotaOp(storage, { op: 'reserve', day: DAY, client: 'a', units: 9, limits });
    // The playlist had 30 videos: 3 units, not 9.
    await applyQuotaOp(storage, { op: 'settle', day: DAY, client: 'a', units: -6 });
    expect(await applyQuotaOp(storage, { op: 'reserve', day: DAY, client: 'a', units: 7, limits })).toEqual({
      ok: true,
      remaining: 10,
    });
    // Never below zero, and a settle for another day is ignored.
    await applyQuotaOp(storage, { op: 'settle', day: DAY, client: 'a', units: -100 });
    await applyQuotaOp(storage, { op: 'settle', day: '2026-12-06', client: 'a', units: 5 });
    expect(await storage.get('total')).toBe(0);
  });

  it('starts from zero on a new Pacific day and forgets the previous one', async () => {
    const storage = new MapStorage();
    await applyQuotaOp(storage, { op: 'reserve', day: DAY, client: 'a', units: 10, limits });
    expect(
      await applyQuotaOp(storage, { op: 'reserve', day: DAY, client: 'a', units: 1, limits }),
    ).toMatchObject({
      ok: false,
    });
    expect(
      await applyQuotaOp(storage, { op: 'reserve', day: '2026-12-08', client: 'a', units: 1, limits }),
    ).toEqual({ ok: true, remaining: 19 });
    expect(storage.size).toBe(3); // day, total and one client
  });
});

describe('MemoryQuotaStore', () => {
  it('never over-reserves under concurrent requests', async () => {
    const store = new MemoryQuotaStore();
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        store.apply({ op: 'reserve', day: DAY, client: `c${i}`, units: 1, limits }),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(20);
  });
});

describe('QuotaCounter (Durable Object)', () => {
  /** A namespace whose single object is a real QuotaCounter over in-memory storage. */
  function namespace(): { ns: DurableObjectNamespace; names: string[] } {
    const counter = new QuotaCounter({ storage: new MapStorage() });
    const names: string[] = [];
    const ns = {
      idFromName: (name: string) => {
        names.push(name);
        return { name };
      },
      get: () => ({
        fetch: (input: RequestInfo | URL, init?: RequestInit) => counter.fetch(new Request(input, init)),
      }),
    } as unknown as DurableObjectNamespace;
    return { ns, names };
  }

  it('is one global counter shared through the binding', async () => {
    const { ns, names } = namespace();
    const a = new DurableQuotaStore(ns);
    const b = new DurableQuotaStore(ns);
    expect(await a.apply({ op: 'reserve', day: DAY, client: 'x', units: 9, limits })).toMatchObject({
      ok: true,
    });
    expect(await b.apply({ op: 'reserve', day: DAY, client: 'y', units: 9, limits })).toMatchObject({
      ok: true,
    });
    expect(await a.apply({ op: 'reserve', day: DAY, client: 'z', units: 9, limits })).toEqual({
      ok: false,
      scope: 'daily',
      remaining: 2,
    });
    expect(new Set(names).size).toBe(1);
  });

  it('rejects malformed operations', async () => {
    const counter = new QuotaCounter({ storage: new MapStorage() });
    const post = (body: unknown) =>
      counter.fetch(new Request('https://quota/apply', { method: 'POST', body: JSON.stringify(body) }));
    expect((await post({ op: 'reserve', day: 'today', client: 'a', units: 1, limits })).status).toBe(400);
    expect((await post({ op: 'reserve', day: DAY, client: 'a', units: 1 })).status).toBe(400);
    expect((await post({ op: 'reserve', day: DAY, client: 'a', units: 1e9, limits })).status).toBe(400);
    expect((await post({ op: 'drop', day: DAY, client: 'a', units: 1 })).status).toBe(400);
    expect(
      (await counter.fetch(new Request('https://quota/apply', { method: 'POST', body: '{' }))).status,
    ).toBe(400);
    expect((await post({ op: 'reserve', day: DAY, client: 'a', units: 1, limits })).status).toBe(200);
  });

  it('surfaces errors of the object to the caller', async () => {
    const broken = {
      idFromName: () => ({}),
      get: () => ({ fetch: async () => new Response('boom', { status: 500 }) }),
    } as unknown as DurableObjectNamespace;
    await expect(
      new DurableQuotaStore(broken).apply({ op: 'reserve', day: DAY, client: 'a', units: 1, limits }),
    ).rejects.toThrow('500');
  });
});
