import { describe, expect, it } from 'vitest';
import type { Channel, Program } from '../types';
import {
  airingTimeline,
  airingsForDate,
  airingsInRange,
  dayBlocks,
  dayMatches,
  episodePool,
  hashString,
  resolveSlot,
} from './schedule';
import { tzOffset, zonedParts, zonedToEpoch } from './time';

const TZ = 'America/Sao_Paulo';

function program(id: string, durations: number[], live = false): Program {
  return {
    id,
    title: id,
    episodes: durations.map((d, i) => ({ id: `${id}-${i}`.padEnd(11, 'x').slice(0, 11), title: `${id} ${i}`, duration: d, live })),
  };
}

const programs: Record<string, Program> = {
  morning: program('morning', [600, 900, 300]),
  afternoon: program('afternoon', [1200, 1200]),
  night: program('night', [1800]),
  radio: program('radio', [0], true),
};

const channel: Channel = {
  id: 'test',
  number: 101,
  name: 'Test',
  lang: 'pt',
  category: 'kids',
  timezone: TZ,
  fallback: 'night',
  schedule: [
    { days: 'weekdays', start: '06:00', end: '12:00', program: 'morning' },
    { days: 'weekdays', start: '12:00', end: '18:00', program: 'afternoon' },
    { days: 'weekend', start: '08:00', end: '20:00', program: 'afternoon' },
  ],
};

/** 2026-12-02 is a Wednesday. */
const at = (h: number, m = 0, s = 0, day = 2) => zonedToEpoch(2026, 12, day, h * 60 + m, TZ) + s * 1000;

describe('time helpers', () => {
  it('converts Brasília wall clock to epoch and back', () => {
    const t = at(14, 30);
    expect(new Date(t).toISOString()).toBe('2026-12-02T17:30:00.000Z');
    const p = zonedParts(t, TZ);
    expect([p.hour, p.minute, p.weekday]).toEqual([14, 30, 3]);
    expect(tzOffset(t, TZ)).toBe(-3 * 3600_000);
  });

  it('handles midnight as 24:00 of the previous day', () => {
    expect(zonedToEpoch(2026, 12, 2, 1440, TZ)).toBe(zonedToEpoch(2026, 12, 3, 0, TZ));
  });

  it('handles DST transitions (New York, spring forward)', () => {
    // 2026-03-08 02:00 local does not exist in New York; 03:00 does.
    const tz = 'America/New_York';
    const three = zonedToEpoch(2026, 3, 8, 180, tz);
    expect(zonedParts(three, tz).hour).toBe(3);
    const one = zonedToEpoch(2026, 3, 8, 60, tz);
    expect((three - one) / 3600_000).toBe(1);
  });
});

describe('dayBlocks', () => {
  it('fills gaps with the fallback program and covers the whole day', () => {
    const blocks = dayBlocks(channel, programs, 3);
    expect(blocks[0]).toEqual({ start: 0, end: 360, programId: 'night' });
    expect(blocks.at(-1)).toEqual({ start: 1080, end: 1440, programId: 'night' });
    expect(blocks.reduce((sum, b) => sum + (b.end - b.start), 0)).toBe(1440);
  });

  it('uses weekend blocks on Saturday', () => {
    const blocks = dayBlocks(channel, programs, 6);
    expect(blocks.map((b) => b.programId)).toEqual(['night', 'afternoon', 'night']);
  });

  it('clips overlapping blocks and replaces unknown programs by the fallback', () => {
    const ch: Channel = {
      ...channel,
      schedule: [
        { days: 'daily', start: '00:00', end: '10:00', program: 'morning' },
        { days: 'daily', start: '08:00', end: '12:00', program: 'ghost' },
      ],
    };
    const blocks = dayBlocks(ch, programs, 1);
    expect(blocks).toEqual([
      { start: 0, end: 600, programId: 'morning' },
      { start: 600, end: 1440, programId: 'night' },
    ]);
  });

  it('matches day specs', () => {
    expect(dayMatches('weekdays', 1)).toBe(true);
    expect(dayMatches('weekdays', 0)).toBe(false);
    expect(dayMatches(['sat'], 6)).toBe(true);
  });
});

describe('resolveSlot', () => {
  it('is deterministic and starts each airing at an episode boundary', () => {
    const slot = resolveSlot(channel, programs, at(6, 0));
    expect(slot?.airing.programId).toBe('morning');
    expect(slot?.offset).toBe(0);
    expect(slot?.episodeStart).toBe(at(6, 0));
    expect(resolveSlot(channel, programs, at(6, 0))?.episode.id).toBe(slot?.episode.id);
  });

  it('walks through the episodes as time passes', () => {
    const first = resolveSlot(channel, programs, at(6, 0))!;
    const len = first.episode.duration;
    const later = resolveSlot(channel, programs, at(6, 0, len + 5))!;
    expect(later.episode.id).not.toBe(first.episode.id);
    expect(later.offset).toBe(5);
    expect(first.nextEpisode?.episode.id).toBe(later.episode.id);
    expect(first.nextEpisode?.start).toBe(later.episodeStart);
  });

  it('loops the playlist inside long airings', () => {
    // morning pool totals 1800 s, so 06:30 is the start of a new cycle.
    const a = resolveSlot(channel, programs, at(6, 0))!;
    const b = resolveSlot(channel, programs, at(6, 30))!;
    expect(b.episode.id).toBe(a.episode.id);
    expect(b.offset).toBe(0);
  });

  it('caps the last episode at the airing end and points to the next airing', () => {
    const slot = resolveSlot(channel, programs, at(11, 59, 30))!;
    expect(slot.episodeEnd).toBeLessThanOrEqual(at(12, 0));
    expect(slot.nextAiring?.programId).toBe('afternoon');
  });

  it('rotates the starting episode by date', () => {
    const ids = new Set<string>();
    for (let d = 1; d <= 10; d++) {
      const day = new Date(Date.UTC(2026, 11, d)).getUTCDay();
      if (day === 0 || day === 6) continue;
      ids.add(resolveSlot(channel, programs, zonedToEpoch(2026, 12, d, 360, TZ))!.episode.id);
    }
    expect(ids.size).toBeGreaterThan(1);
  });

  it('replaces a broken video by a deterministic stand-in without moving the timeline', () => {
    const base = resolveSlot(channel, programs, at(7, 0, 30))!;
    const failed = new Set([base.episode.id]);
    const a = resolveSlot(channel, programs, at(7, 0, 30), failed)!;
    const b = resolveSlot(channel, programs, at(7, 0, 30), new Set(failed))!;
    expect(a.replaced?.id).toBe(base.episode.id);
    expect(a.episode.id).not.toBe(base.episode.id);
    expect(a.episode.id).toBe(b.episode.id);
    expect(a.unplayable).toBeUndefined();
    // The stand-in starts with the broken episode's slot, and plays from the same second of it.
    expect(a.episodeStart).toBe(base.episodeStart);
    expect(a.episodeEnd).toBeLessThanOrEqual(base.episodeEnd);
    expect(a.playFrom).toBe(base.offset);
    // The rest of the day does not move: the next scheduled episode starts when it always did.
    const next = resolveSlot(channel, programs, base.episodeEnd)!;
    expect(resolveSlot(channel, programs, base.episodeEnd, failed)!.episodeStart).toBe(next.episodeStart);
  });

  it('chains stand-ins across the whole broken slot, with no dead air', () => {
    for (const minute of [0, 20, 40]) {
      const base = resolveSlot(channel, programs, at(7, minute))!;
      const failed = new Set([base.episode.id]);
      let t = base.episodeStart;
      let pieces = 0;
      while (t < base.episodeEnd) {
        const s = resolveSlot(channel, programs, t, failed)!;
        expect(s.replaced?.id).toBe(base.episode.id);
        expect(s.episodeStart).toBe(t);
        expect(s.playFrom).toBe(0);
        expect(s.episodeEnd).toBeGreaterThan(t);
        // A stand-in never runs past its own length: the engine reloads at each piece instead of going quiet.
        expect(s.episodeEnd - s.episodeStart).toBeLessThanOrEqual(s.episode.duration * 1000);
        if (s.episodeEnd < base.episodeEnd) expect(s.nextEpisode?.start).toBe(s.episodeEnd);
        t = s.episodeEnd;
        pieces++;
      }
      expect(t).toBe(base.episodeEnd);
      expect(pieces).toBeGreaterThan(0);
    }
  });

  it('keeps a short stand-in playing through a long live airing (same answer on every device)', () => {
    const lofi: Channel = {
      ...channel,
      id: 'lofi',
      fallback: 'mixes',
      schedule: [{ days: 'daily', start: '09:00', end: '12:00', program: 'streams' }],
    };
    const progs: Record<string, Program> = { streams: program('streams', [0, 0], true), mixes: program('mixes', [1800]) };
    const failed = new Set(progs.streams!.episodes.map((e) => e.id));
    const key = (s: { episode: { id: string }; episodeStart: number }) => `${s.episode.id}|${s.episodeStart}`;

    const s0900 = resolveSlot(lofi, progs, at(9, 0), failed)!;
    const s0929 = resolveSlot(lofi, progs, at(9, 29), failed)!;
    const s0931 = resolveSlot(lofi, progs, at(9, 31), failed)!;
    const s1035 = resolveSlot(lofi, progs, at(10, 35), failed)!;
    const s1150 = resolveSlot(lofi, progs, at(11, 50), failed)!;

    expect(s0900.episode.id).toBe(progs.mixes!.episodes[0]!.id);
    expect(s0900.replaced?.live).toBe(true);
    expect(key(s0929)).toBe(key(s0900));
    expect(s0929.playFrom).toBe(29 * 60);
    expect(s0900.episodeEnd).toBe(at(9, 30));
    expect(s0900.nextEpisode).toEqual({ episode: progs.mixes!.episodes[0], start: at(9, 30) });

    // A new piece every 30 minutes: the engine sees a new key and reloads instead of showing an intermission.
    expect(key(s0931)).not.toBe(key(s0900));
    expect([s0931.episodeStart, s0931.episodeEnd, s0931.playFrom]).toEqual([at(9, 30), at(10, 0), 60]);
    expect([s1035.episodeStart, s1035.episodeEnd, s1035.playFrom]).toEqual([at(10, 30), at(11, 0), 300]);
    expect([s1150.episodeStart, s1150.episodeEnd, s1150.playFrom]).toEqual([at(11, 30), at(12, 0), 1200]);
    expect(s1150.nextEpisode).toBeNull();
    expect(resolveSlot(lofi, progs, at(11, 50), new Set(failed))).toEqual(s1150);
  });

  it('falls back to the fallback program when the whole program is broken', () => {
    const failed = new Set(programs.morning!.episodes.map((e) => e.id));
    const slot = resolveSlot(channel, programs, at(7, 0), failed)!;
    expect(slot.episode.id.startsWith('night')).toBe(true);
    expect(episodePool(channel, programs, 'morning')).toHaveLength(3);
  });

  it('looks for a stand-in in the other programs of the channel before giving up', () => {
    const failed = new Set([...programs.morning!.episodes, ...programs.night!.episodes].map((e) => e.id));
    const slot = resolveSlot(channel, programs, at(7, 0), failed)!;
    expect(slot.episode.id.startsWith('afternoon')).toBe(true);
    expect(slot.replaced?.id.startsWith('morning')).toBe(true);
    expect(slot.unplayable).toBeUndefined();
  });

  it('marks the slot unplayable when nothing on the channel can play (no known-broken video handed out)', () => {
    const solo: Channel = { ...channel, id: 'solo', fallback: 'night', schedule: [] };
    const failed = new Set(programs.night!.episodes.map((e) => e.id));
    const slot = resolveSlot(solo, programs, at(7, 0), failed)!;
    // The airing is still described (the guide needs it), but the engine must not load it.
    expect(slot.airing.programId).toBe('night');
    expect(slot.episode.id).toBe(programs.night!.episodes[0]!.id);
    expect(slot.replaced).toBeUndefined();
    expect(slot.unplayable).toBe(true);
    expect(resolveSlot(solo, programs, at(7, 0))!.unplayable).toBeUndefined();
  });

  it('lets a live stream fill the whole airing', () => {
    const ch: Channel = { ...channel, schedule: [{ days: 'daily', start: '00:00', end: '24:00', program: 'radio' }] };
    const slot = resolveSlot(ch, programs, at(15, 10))!;
    expect(slot.episode.live).toBe(true);
    expect(slot.episodeStart).toBe(at(0, 0));
    expect(slot.episodeEnd).toBe(at(0, 0, 0, 3));
    expect(slot.nextEpisode).toBeNull();
  });

  it('agrees with the airing timeline', () => {
    const airing = airingsForDate(channel, programs, 2026, 12, 2).find((a) => a.programId === 'afternoon')!;
    const timeline = airingTimeline(channel, programs, airing);
    expect(timeline[0]!.start).toBe(airing.start);
    expect(timeline.at(-1)!.end).toBe(airing.end);
    for (const entry of timeline.slice(0, 6)) {
      const slot = resolveSlot(channel, programs, entry.start + 1000)!;
      expect(slot.episode.id).toBe(entry.episode.id);
      expect(slot.episodeStart).toBe(entry.start);
    }
  });
});

describe('airingsInRange', () => {
  it('returns contiguous airings across midnight', () => {
    const list = airingsInRange(channel, programs, at(20, 0), at(8, 0, 0, 3));
    for (let i = 1; i < list.length; i++) expect(list[i]!.start).toBe(list[i - 1]!.end);
    expect(list[0]!.start).toBeLessThanOrEqual(at(20, 0));
    expect(list.at(-1)!.end).toBeGreaterThanOrEqual(at(8, 0, 0, 3));
  });
});

describe('hashString', () => {
  it('is stable', () => {
    expect(hashString('chiquinha')).toBe(hashString('chiquinha'));
    expect(hashString('a')).not.toBe(hashString('b'));
  });
});
