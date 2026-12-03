import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bestOffset, Clock, sampleOffset } from './clock';

describe('clock offset', () => {
  it('centres the server time in the round trip', () => {
    // Local clock 10 s behind: request at 1000, reply at 1200, server said 11100 (sent mid-way).
    const s = sampleOffset(1000, 1200, 11_100);
    expect(s.rtt).toBe(200);
    expect(s.offset).toBe(10_000);
  });

  it('prefers the sample with the lowest round-trip time', () => {
    expect(
      bestOffset([
        { offset: 500, rtt: 900 },
        { offset: 120, rtt: 40 },
        { offset: 300, rtt: 200 },
      ]),
    ).toBe(120);
    expect(bestOffset([])).toBe(0);
  });
});

// ----------------------------------------------------------------------------- Clock against fake time and network

/** Device wall clock (Date.now) and monotonic clock (performance.now), moved by hand. */
let wall = 0;
let mono = 0;
/** Real time: what the server says. */
let server = 0;
let session: Map<string, string>;
let calls: { url: string; method: string }[];
/** Response of the Worker's /time: a status, or 'down' (network error). */
let timeReply: number | 'down' = 200;

function advance(ms: number): void {
  wall += ms;
  mono += ms;
  server += ms;
}

beforeEach(() => {
  wall = 1_000_000;
  mono = 5_000;
  server = wall;
  timeReply = 200;
  calls = [];
  session = new Map();
  vi.spyOn(Date, 'now').mockImplementation(() => wall);
  vi.spyOn(performance, 'now').mockImplementation(() => mono);
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => session.get(k) ?? null,
    setItem: (k: string, v: string) => void session.set(k, v),
    removeItem: (k: string) => void session.delete(k),
  });
  vi.stubGlobal('location', { href: 'https://tv.example.test/' });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    if (url.endsWith('/time')) {
      if (timeReply === 'down') throw new TypeError('Failed to fetch');
      if (timeReply !== 200) return new Response('{"error":"rate limited"}', { status: timeReply });
      return new Response(JSON.stringify({ now: server }), { status: 200 });
    }
    // The static host: whole seconds in the Date header.
    return new Response(null, { status: 200, headers: { date: new Date(server).toUTCString() } });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Clock.sync', () => {
  it('measures the offset against the Worker', async () => {
    server = wall + 600_000;
    const clock = new Clock('https://worker.example.test');
    expect(await clock.sync()).toBe(600_000);
    expect(clock.isSynced).toBe(true);
    expect(calls.every((c) => c.url.endsWith('/time'))).toBe(true);
  });

  it('falls back to the Date header when /time answers with an HTTP error (429, 5xx)', async () => {
    server = wall + 600_000;
    timeReply = 429;
    const clock = new Clock('https://worker.example.test');
    const offset = await clock.sync();
    expect(calls.some((c) => c.method === 'HEAD' && c.url === 'https://tv.example.test/')).toBe(true);
    expect(Math.abs(offset - 600_000)).toBeLessThanOrEqual(1000);
    expect(clock.isSynced).toBe(true);
    // A rate-limited Worker is asked once per measurement, not once per sample.
    expect(calls.filter((c) => c.url.endsWith('/time'))).toHaveLength(1);
  });

  it('falls back to the Date header when the Worker is unreachable', async () => {
    server = wall - 120_000;
    timeReply = 'down';
    const clock = new Clock('https://worker.example.test');
    expect(Math.abs((await clock.sync()) + 120_000)).toBeLessThanOrEqual(1000);
  });

  it('shares a measurement in flight and skips one made less than `minGap` ago', async () => {
    const clock = new Clock('https://worker.example.test');
    await Promise.all([clock.sync(), clock.sync()]);
    expect(calls).toHaveLength(3);
    advance(60_000);
    await clock.sync({ minGap: 10 * 60_000 });
    expect(calls).toHaveLength(3);
    advance(10 * 60_000);
    await clock.sync({ minGap: 10 * 60_000 });
    expect(calls).toHaveLength(6);
  });

  it('ignores a sample taken while the device clock was stepped (negative round trip)', async () => {
    const clock = new Clock('https://worker.example.test');
    const realFetch = fetch;
    let first = true;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (first) {
        first = false;
        wall -= 300_000; // the device clock goes 5 min back while the request is out
      }
      return realFetch(url, init);
    });
    expect(await clock.sync()).toBe(300_000);
  });

  it('keeps the current offset when a new measurement differs by less than a second', async () => {
    server = wall + 5_000;
    const clock = new Clock('https://worker.example.test');
    expect(await clock.sync()).toBe(5_000);
    server += 400;
    expect(await clock.sync()).toBe(5_000);
    server += 2_000;
    expect(await clock.sync()).toBe(7_400);
  });
});

describe('Clock.check (device clock steps)', () => {
  it('stays quiet while the device clock runs normally', () => {
    const clock = new Clock('');
    for (let i = 0; i < 10; i++) {
      advance(1000);
      expect(clock.check()).toBe(false);
    }
  });

  it('keeps now() continuous when the device clock is set back, and asks for a new measurement', () => {
    const clock = new Clock('');
    clock.offset = 600_000;
    advance(1000);
    clock.check();
    const before = clock.now();
    // NTP (or the viewer) sets the device clock 5 min back between two ticks.
    advance(1000);
    wall -= 300_000;
    expect(clock.check()).toBe(true);
    expect(clock.offset).toBe(900_000);
    expect(clock.now() - before).toBe(1000);
    // The corrected offset survives a reload of the tab.
    expect(JSON.parse(session.get('chiquinhatv:clock')!)).toEqual({ offset: 900_000 });
  });

  it('asks for a new measurement (without guessing) when the device clock moves ahead', async () => {
    // The Pi kiosk case: booted 10 min behind, measured +10 min, then NTP steps the clock forward.
    server = wall + 600_000;
    const clock = new Clock('https://worker.example.test');
    await clock.sync();
    expect(clock.offset).toBe(600_000);
    advance(1000);
    wall += 600_000;
    // Ahead could also be a device that slept (the monotonic clock may stop meanwhile): the offset is not touched.
    expect(clock.check()).toBe(true);
    expect(clock.offset).toBe(600_000);
    expect(await clock.sync()).toBe(0);
  });

  it('treats a sleep (wall clock moved, monotonic clock did not) as a reason to measure, not as an error', () => {
    const clock = new Clock('');
    clock.offset = 3_000;
    wall += 3_600_000;
    server += 3_600_000;
    expect(clock.check()).toBe(true);
    expect(clock.offset).toBe(3_000);
  });

  it('asks again at most once a minute when the device clock keeps jumping', () => {
    const clock = new Clock('');
    advance(1000);
    wall -= 10_000;
    expect(clock.check()).toBe(true);
    advance(1000);
    wall -= 10_000;
    expect(clock.check()).toBe(false);
    for (let i = 0; i < 58; i++) {
      advance(1000);
      expect(clock.check()).toBe(false);
    }
    // The second jump was not forgotten: it is measured once the minute is over.
    advance(1000);
    expect(clock.check()).toBe(true);
    advance(1000);
    expect(clock.check()).toBe(false);
  });
});
