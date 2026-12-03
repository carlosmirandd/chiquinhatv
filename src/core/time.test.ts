import { describe, expect, it } from 'vitest';
import { startOfLocalDay, tzOffset, zonedParts, zonedToEpoch } from './time';

const H = 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();
/** "HH:MM" of an instant in a zone. */
const wall = (ms: number, tz: string) => {
  const p = zonedParts(ms, tz);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};

describe('zonedToEpoch across DST changes', () => {
  // Contract: a wall time that does not exist (gap) moves forward to the end of the gap (the switch itself); a wall
  // time that exists twice (overlap) resolves to its first occurrence. It must hold on both sides of UTC.

  it('America/New_York: gap forward, overlap first (west of UTC)', () => {
    const tz = 'America/New_York';
    // 2026-03-08 02:00 EST → 03:00 EDT: 02:30 does not exist and becomes 03:00 EDT.
    expect(iso(zonedToEpoch(2026, 3, 8, 150, tz))).toBe('2026-03-08T07:00:00.000Z');
    expect(wall(zonedToEpoch(2026, 3, 8, 150, tz), tz)).toBe('03:00');
    // 2026-11-01 02:00 EDT → 01:00 EST: 01:30 happens twice; the first one is 05:30Z (EDT).
    expect(iso(zonedToEpoch(2026, 11, 1, 90, tz))).toBe('2026-11-01T05:30:00.000Z');
  });

  it('Europe/Berlin: gap forward, overlap first (east of UTC)', () => {
    const tz = 'Europe/Berlin';
    // 2026-03-29 02:00 CET → 03:00 CEST: 02:30 does not exist and becomes 03:00 CEST (01:00Z), not 01:30 CET.
    const gap = zonedToEpoch(2026, 3, 29, 150, tz);
    expect(iso(gap)).toBe('2026-03-29T01:00:00.000Z');
    expect(wall(gap, tz)).toBe('03:00');
    // 2026-10-25 03:00 CEST → 02:00 CET: 02:30 happens twice; the first one is 00:30Z (CEST).
    expect(iso(zonedToEpoch(2026, 10, 25, 150, tz))).toBe('2026-10-25T00:30:00.000Z');
    expect(tzOffset(zonedToEpoch(2026, 10, 25, 150, tz), tz)).toBe(2 * H);
  });

  it('keeps boundaries in order through a gap, on both sides of UTC', () => {
    const minutes = [0, 60, 90, 120, 150, 180, 210, 240, 1440];
    for (const [tz, m, d] of [
      ['Europe/Berlin', 3, 29],
      ['America/New_York', 3, 8],
      ['Africa/Cairo', 4, 24],
    ] as const) {
      const instants = minutes.map((min) => zonedToEpoch(2026, m, d, min, tz));
      for (let i = 1; i < instants.length; i++) expect(instants[i]!).toBeGreaterThanOrEqual(instants[i - 1]!);
    }
    const tz = 'Europe/Berlin';
    // Outside the gap nothing moves.
    expect(wall(zonedToEpoch(2026, 3, 29, 60, tz), tz)).toBe('01:00');
    expect(wall(zonedToEpoch(2026, 3, 29, 240, tz), tz)).toBe('04:00');
  });

  it('Africa/Cairo and Asia/Beirut: a day that starts at 01:00 starts on that day, not at 23:00 the day before', () => {
    // Egypt springs forward at 00:00 on the last Friday of April (2026-04-24): 00:00 → 01:00 EEST.
    const cairo = zonedToEpoch(2026, 4, 24, 0, 'Africa/Cairo');
    expect(iso(cairo)).toBe('2026-04-23T22:00:00.000Z');
    expect(zonedParts(cairo, 'Africa/Cairo').day).toBe(24);
    expect(wall(cairo, 'Africa/Cairo')).toBe('01:00');
    // Lebanon springs forward at 00:00 on the last Sunday of March (2026-03-29).
    const beirut = zonedToEpoch(2026, 3, 29, 0, 'Asia/Beirut');
    expect(zonedParts(beirut, 'Asia/Beirut').day).toBe(29);
    expect(wall(beirut, 'Asia/Beirut')).toBe('01:00');
    // The local day containing noon starts at that first instant.
    expect(startOfLocalDay(zonedToEpoch(2026, 4, 24, 12 * 60, 'Africa/Cairo'), 'Africa/Cairo')).toBe(cairo);
  });

  it('is unchanged away from transitions and in zones without DST', () => {
    expect(iso(zonedToEpoch(2026, 12, 3, 14 * 60, 'America/Sao_Paulo'))).toBe('2026-12-03T17:00:00.000Z');
    expect(iso(zonedToEpoch(2026, 7, 1, 0, 'Europe/Berlin'))).toBe('2026-06-30T22:00:00.000Z');
    expect(iso(zonedToEpoch(2026, 1, 1, 0, 'Asia/Tokyo'))).toBe('2025-12-31T15:00:00.000Z');
    expect(iso(zonedToEpoch(2026, 1, 1, 0, 'UTC'))).toBe('2026-01-01T00:00:00.000Z');
    expect(iso(zonedToEpoch(2026, 1, 1, 0, 'Asia/Kolkata'))).toBe('2025-12-31T18:30:00.000Z');
  });
});
