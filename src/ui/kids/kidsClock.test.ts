import { afterEach, describe, expect, it, vi } from 'vitest';
import { Clock } from '../../core/clock';
import { KidsClock, isTimeZone, kidsNow, routineZone } from './kidsClock';

const H = 3_600_000;

/** Device clock, server offset, monotonic clock and the last server measurement, moved by hand. */
function fakeSource() {
  const src = {
    device: 1_000_000_000,
    offset: 0,
    mono: 10_000,
    measured: -Infinity,
    /** What ctx.clock.now() returns. */
    get wall() {
      return src.device + src.offset;
    },
    /** Real time passes. */
    advance(ms: number) {
      src.device += ms;
      src.mono += ms;
    },
  };
  const clock = new KidsClock({
    now: () => src.device + src.offset,
    device: () => src.device,
    mono: () => src.mono,
    measuredSince: () => src.measured,
  });
  return { src, clock };
}

describe('KidsClock', () => {
  it('follows the corrected clock while it runs with the monotonic clock', () => {
    const { src, clock } = fakeSource();
    expect(clock.now()).toBe(src.wall);
    src.advance(1000);
    expect(clock.now()).toBe(src.wall);
    // Small drift (timer jitter, a sub-second offset change) is taken as is.
    src.offset += 400;
    expect(clock.now()).toBe(src.wall);
  });

  it('follows a new server offset (the first measurement after the app opened)', () => {
    const { src, clock } = fakeSource();
    // Opened with the device clock 13 h ahead (changed while the app was closed): nothing better is known yet.
    src.device += 13 * H;
    expect(clock.now()).toBe(src.wall);
    src.advance(300);
    src.offset = -13 * H;
    src.measured = src.mono - 300;
    expect(clock.now()).toBe(src.wall);
    src.advance(1000);
    expect(clock.now()).toBe(src.wall);
  });

  it('does not follow a device clock set forward while the app is open', () => {
    const { src, clock } = fakeSource();
    const t0 = clock.now();
    src.advance(1000);
    clock.now();
    // The child sets the tablet to tomorrow morning: the corrected clock jumps 13 h (not measured yet).
    src.advance(1000);
    src.device += 13 * H;
    expect(clock.now()).toBe(t0 + 2000);
    src.advance(1000);
    expect(clock.now()).toBe(t0 + 3000);
  });

  it('does not follow a device clock set back either', () => {
    const { src, clock } = fakeSource();
    const t0 = clock.now();
    src.advance(1000);
    src.device -= 11 * H;
    expect(clock.now()).toBe(t0 + 1000);
    // The shared clock compensates a step back at its next check: continuous again.
    src.offset += 11 * H;
    src.advance(1000);
    expect(clock.now()).toBe(t0 + 2000);
    expect(src.wall).toBe(t0 + 2000);
  });

  it('agrees again once the server measurement corrects the offset', () => {
    const { src, clock } = fakeSource();
    const t0 = clock.now();
    src.advance(1000);
    src.device += 13 * H;
    expect(clock.now()).toBe(t0 + 1000);
    // Measured: the offset now cancels the step, so the corrected clock is right again.
    src.advance(1000);
    src.offset = -13 * H;
    src.measured = src.mono - 500;
    expect(clock.now()).toBe(t0 + 2000);
    src.advance(1000);
    expect(clock.now()).toBe(src.wall);
    expect(src.wall).toBe(t0 + 3000);
  });

  it('takes a step a server measurement vouches for (a device that slept with the page open)', () => {
    const { src, clock } = fakeSource();
    clock.now();
    // Slept 8 h: the device clock is right, but the monotonic clock stopped.
    src.device += 8 * H;
    src.mono += 50;
    const held = clock.now();
    expect(held).toBeLessThan(src.wall - 7 * H);
    // The resync started right after the wake-up (same tick as the reading that saw the step) and confirms it.
    src.measured = src.mono - 20;
    src.advance(300);
    expect(clock.now()).toBe(src.wall);
    src.advance(1000);
    expect(clock.now()).toBe(src.wall);
  });

  it('ignores a measurement that started before the step', () => {
    const { src, clock } = fakeSource();
    clock.now();
    src.measured = src.mono + 100;
    src.advance(1000);
    clock.now();
    // The step comes after that measurement started, seconds later.
    src.advance(5000);
    src.device += 13 * H;
    expect(clock.now()).toBeLessThan(src.wall - 12 * H);
    // Offline: no new measurement, the step is never taken.
    for (let i = 0; i < 10; i++) {
      src.advance(1000);
      expect(clock.now()).toBeLessThan(src.wall - 12 * H);
    }
  });

  it('is not fooled by a step forward then back while offline (the shared clock compensates the second one)', () => {
    const { src, clock } = fakeSource();
    const t0 = clock.now();
    src.advance(1000);
    src.device += 13 * H;
    expect(clock.now()).toBe(t0 + 1000);
    // Back to the real time: the shared clock takes it as a step back and compensates, so it reads 13 h ahead.
    src.advance(1000);
    src.device -= 13 * H;
    src.offset += 13 * H;
    expect(clock.now()).toBe(t0 + 2000);
    src.advance(1000);
    expect(clock.now()).toBe(t0 + 3000);
  });
});

describe('kidsNow with the app clock', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Device clock, monotonic clock and the server's real time. */
  function world() {
    const w = { wall: 1_800_000_000_000, mono: 5_000, server: 1_800_000_000_000, online: true };
    vi.spyOn(Date, 'now').mockImplementation(() => w.wall);
    vi.spyOn(performance, 'now').mockImplementation(() => w.mono);
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    vi.stubGlobal('location', { href: 'https://tv.example.test/' });
    vi.stubGlobal('fetch', async () => {
      if (!w.online) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ now: w.server }), { status: 200 });
    });
    return w;
  }

  it('online: a device clock set forward is undone by the resync', async () => {
    const w = world();
    const ctx = { clock: new Clock('https://worker.example.test') };
    const t0 = kidsNow(ctx);
    w.wall += 13 * H; // the child sets the tablet to tomorrow morning
    w.mono += 1000;
    w.server += 1000;
    ctx.clock.check();
    expect(kidsNow(ctx)).toBe(t0 + 1000);
    await ctx.clock.sync();
    expect(ctx.clock.now()).toBe(w.server);
    expect(kidsNow(ctx)).toBe(w.server);
  });

  it('offline: the step is never taken', async () => {
    const w = world();
    const ctx = { clock: new Clock('https://worker.example.test') };
    const t0 = kidsNow(ctx);
    w.online = false;
    w.wall += 13 * H;
    w.mono += 1000;
    expect(ctx.clock.check()).toBe(true);
    await ctx.clock.sync();
    expect(ctx.clock.now()).toBe(w.wall);
    expect(kidsNow(ctx)).toBe(t0 + 1000);
  });

  it('a device that slept: the resync confirms the device clock', async () => {
    const w = world();
    const ctx = { clock: new Clock('https://worker.example.test') };
    kidsNow(ctx);
    // 8 h of sleep; the monotonic clock stopped meanwhile.
    w.wall += 8 * H;
    w.server += 8 * H;
    w.mono += 20;
    expect(ctx.clock.check()).toBe(true);
    const sync = ctx.clock.sync();
    expect(kidsNow(ctx)).toBeLessThan(w.wall - 7 * H);
    await sync;
    expect(kidsNow(ctx)).toBe(w.wall);
  });
});

describe('routine zone', () => {
  it('validates IANA zones', () => {
    expect(isTimeZone('America/Sao_Paulo')).toBe(true);
    expect(isTimeZone('UTC')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
    expect(isTimeZone('')).toBe(false);
    expect(isTimeZone(42)).toBe(false);
    expect(isTimeZone(undefined)).toBe(false);
  });

  it('uses the zone a grown-up saved, not the device zone', () => {
    expect(routineZone({ timeZone: 'America/Sao_Paulo' }, 'Asia/Tokyo')).toBe('America/Sao_Paulo');
    expect(routineZone({ timeZone: 'nope' }, 'Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(routineZone({}, 'Asia/Tokyo')).toBe('Asia/Tokyo');
  });
});
