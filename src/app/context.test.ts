import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Channel, Grade } from '../types';
import { createContext, demoClockAllowed, demoClockOffset } from './context';

const WEEK = 7 * 86_400_000;

function channel(id: string, number: number, category: string): Channel {
  return {
    id,
    number,
    name: id,
    category,
    timezone: 'America/Sao_Paulo',
    fallback: 'p',
    schedule: {},
  } as unknown as Channel;
}

let local: Map<string, string>;

function setup(search = '') {
  local = new Map();
  const memory = (data: Map<string, string>) => ({
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  });
  vi.stubGlobal('localStorage', memory(local));
  vi.stubGlobal('sessionStorage', memory(new Map()));
  vi.stubGlobal('location', { href: `https://tv.example.test/${search}`, search });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('?t= demo clock: development builds only', () => {
  it('is allowed in development or with VITE_DEMO_CLOCK=1, never in a regular production build', () => {
    expect(demoClockAllowed({ DEV: true })).toBe(true);
    expect(demoClockAllowed({ DEV: false })).toBe(false);
    expect(demoClockAllowed({ DEV: false, VITE_DEMO_CLOCK: '1' })).toBe(true);
    expect(demoClockAllowed({ DEV: false, VITE_DEMO_CLOCK: '0' })).toBe(false);
    expect(demoClockAllowed({ DEV: false, VITE_DEMO_CLOCK: 'true' })).toBe(false);
  });

  it('reads ?t=<ISO date> as an offset from now', () => {
    const now = Date.parse('2026-12-03T12:00:00Z');
    expect(demoClockOffset('?t=2026-12-03T13:00:00Z', now)).toBe(3_600_000);
    expect(demoClockOffset('?canal=101', now)).toBe(0);
    expect(demoClockOffset('?t=not-a-date', now)).toBe(0);
  });

  it('a production build ignores ?t= (the shipped app cannot be moved to another time)', () => {
    vi.stubEnv('DEV', false);
    setup('?t=2027-12-01T20:00:00Z');
    const ctx = createContext();
    expect(Math.abs(ctx.now() - Date.now())).toBeLessThan(5_000);
  });
});

describe('createContext: ?t= demo time', () => {
  beforeEach(() => setup('?t=2027-12-01T20:00:00Z'));

  it('shifts the schedule clock only', () => {
    const ctx = createContext();
    expect(Math.abs(ctx.now() - Date.parse('2027-12-01T20:00:00Z'))).toBeLessThan(5_000);
  });

  it('never applies in kids mode: bedtime, the daily limit and the gate follow the real time', () => {
    const ctx = createContext();
    ctx.store.set({ kids: true });
    expect(Math.abs(ctx.now() - Date.now())).toBeLessThan(5_000);
    ctx.store.set({ kids: false });
    expect(Math.abs(ctx.now() - Date.parse('2027-12-01T20:00:00Z'))).toBeLessThan(5_000);
  });

  it('keeps failure expiries on the real clock, so a preview does not hide a video for a year', () => {
    const ctx = createContext();
    ctx.failed.add('vid00000001', true);
    const saved = JSON.parse(local.get('chiquinhatv:failed:v1')!) as Record<string, number>;
    expect(Math.abs(saved.vid00000001! - (Date.now() + WEEK))).toBeLessThan(5_000);
    expect(ctx.failed.has('vid00000001')).toBe(true);
  });

  it('does not drop real failures saved before the preview', () => {
    setup('?t=2027-12-01T20:00:00Z');
    local.set('chiquinhatv:failed:v1', JSON.stringify({ vid00000002: Date.now() + 2 * 86_400_000 }));
    const ctx = createContext();
    expect(ctx.failed.has('vid00000002')).toBe(true);
  });
});

describe('createContext: zap', () => {
  const music = [0, 1, 2, 3, 4].map((i) => channel(`m${i}`, 201 + i, 'music'));
  const kids = channel('k1', 101, 'kids');

  async function withGrade(channels: Channel[]) {
    setup();
    const grade: Grade = {
      version: 1,
      generatedAt: '2026-12-01T00:00:00Z',
      categories: [],
      programs: {},
      channels,
    };
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(grade), { status: 200 }));
    const ctx = createContext();
    await ctx.grade.load();
    return ctx;
  }

  it('wraps from a channel hidden by the filter: CH+ to the first, CH− to the last', async () => {
    const ctx = await withGrade([kids, ...music]);
    ctx.store.set({ channelId: 'k1', category: 'music' });
    ctx.zap(-1);
    expect(ctx.store.get().channelId).toBe('m4');

    ctx.store.set({ channelId: 'k1' });
    ctx.zap(1);
    expect(ctx.store.get().channelId).toBe('m0');
  });

  it('with two visible channels, CH+ and CH− from outside go to different ends', async () => {
    const ctx = await withGrade([kids, music[0]!, music[1]!]);
    ctx.store.set({ channelId: 'k1', category: 'music' });
    ctx.zap(-1);
    expect(ctx.store.get().channelId).toBe('m1');
    ctx.store.set({ channelId: 'k1' });
    ctx.zap(1);
    expect(ctx.store.get().channelId).toBe('m0');
  });

  it('steps and wraps inside the list as before', async () => {
    const ctx = await withGrade([kids, ...music]);
    ctx.store.set({ channelId: 'm4', category: 'music' });
    ctx.zap(1);
    expect(ctx.store.get().channelId).toBe('m0');
    ctx.zap(-1);
    expect(ctx.store.get().channelId).toBe('m4');
    ctx.zap(-1);
    expect(ctx.store.get().channelId).toBe('m3');
  });
});
