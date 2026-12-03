import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Channel, Grade } from '../types';
import { createContext } from './context';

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

afterEach(() => vi.unstubAllGlobals());

describe('createContext: ?t= demo time', () => {
  beforeEach(() => setup('?t=2027-12-01T20:00:00Z'));

  it('shifts the schedule clock only', () => {
    const ctx = createContext();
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
