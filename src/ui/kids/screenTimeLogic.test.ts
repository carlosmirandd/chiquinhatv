import { describe, expect, it } from 'vitest';
import {
  BONUS_MINUTES,
  addWatched,
  allowanceSeconds,
  combineForDay,
  forDay,
  grantBonus,
  isOverLimit,
  localDayKey,
  remainingSeconds,
  sanitizeRecord,
  stepSeconds,
  watchedMinutes,
} from './screenTimeLogic';

const SP = 'America/Sao_Paulo';

describe('screen time', () => {
  it('keys the counter by the viewer local day', () => {
    expect(localDayKey(Date.parse('2026-12-03T23:59:00-03:00'), SP)).toBe('2026-12-03');
    expect(localDayKey(Date.parse('2026-12-04T00:00:00-03:00'), SP)).toBe('2026-12-04');
    // 23:30 in São Paulo is already the next day in Lisbon.
    expect(localDayKey(Date.parse('2026-12-03T23:30:00-03:00'), 'Europe/Lisbon')).toBe('2026-12-04');
  });

  it('starts a fresh counter every day', () => {
    const r = { day: '2026-12-03', seconds: 1800, bonusMin: 15 };
    expect(forDay(r, '2026-12-03')).toBe(r);
    expect(forDay(r, '2026-12-04')).toEqual({ day: '2026-12-04', seconds: 0, bonusMin: 0 });
    expect(forDay(null, '2026-12-04')).toEqual({ day: '2026-12-04', seconds: 0, bonusMin: 0 });
  });

  it('adds watched seconds', () => {
    let r = addWatched(null, '2026-12-03', 1);
    r = addWatched(r, '2026-12-03', 1.5);
    expect(r.seconds).toBe(2.5);
    expect(addWatched(r, '2026-12-03', -3).seconds).toBe(2.5);
    expect(addWatched(r, '2026-12-04', 1)).toEqual({ day: '2026-12-04', seconds: 1, bonusMin: 0 });
  });

  it('clamps the step between ticks', () => {
    expect(stepSeconds(0, 5000)).toBe(0); // first tick
    expect(stepSeconds(1000, 2000)).toBe(1);
    expect(stepSeconds(1000, 61_000)).toBe(5); // tab was frozen
    expect(stepSeconds(5000, 1000)).toBe(0); // clock moved backwards
  });

  it('applies the daily limit', () => {
    expect(allowanceSeconds(0)).toBe(Number.POSITIVE_INFINITY);
    expect(allowanceSeconds(30)).toBe(1800);
    expect(allowanceSeconds(30, 15)).toBe(2700);
    const r = { day: '2026-12-03', seconds: 1799, bonusMin: 0 };
    expect(isOverLimit(r, 30)).toBe(false);
    expect(remainingSeconds(r, 30)).toBe(1);
    expect(isOverLimit({ ...r, seconds: 1800 }, 30)).toBe(true);
    expect(remainingSeconds({ ...r, seconds: 2000 }, 30)).toBe(0);
    expect(isOverLimit({ ...r, seconds: 99_999 }, 0)).toBe(false);
  });

  it('grants at least 15 more minutes from now', () => {
    const over = { day: '2026-12-03', seconds: 1803, bonusMin: 0 };
    const g = grantBonus(over, '2026-12-03', 30);
    expect(isOverLimit(g, 30)).toBe(false);
    expect(remainingSeconds(g, 30)).toBeGreaterThanOrEqual(BONUS_MINUTES * 60);
    expect(remainingSeconds(g, 30)).toBeLessThan((BONUS_MINUTES + 1) * 60);
    // Without a limit there is nothing to grant.
    expect(grantBonus(over, '2026-12-03', 0)).toEqual(over);
    // A bonus granted yesterday does not carry over.
    expect(forDay(g, '2026-12-04').bonusMin).toBe(0);
  });

  it('reports whole minutes', () => {
    expect(watchedMinutes({ day: '2026-12-03', seconds: 119, bonusMin: 0 })).toBe(1);
  });

  it('sanitizes stored data', () => {
    expect(sanitizeRecord(null)).toBeNull();
    expect(sanitizeRecord({ day: 'yesterday', seconds: 5 })).toBeNull();
    expect(sanitizeRecord({ day: '2026-12-03', seconds: -4, bonusMin: 'x' })).toEqual({ day: '2026-12-03', seconds: 0, bonusMin: 0 });
    expect(sanitizeRecord({ day: '2026-12-03', seconds: 60, bonusMin: 15.5 })).toEqual({ day: '2026-12-03', seconds: 60, bonusMin: 15 });
  });

  it('combines copies of the counter for one day: the highest wins, other days are ignored', () => {
    const stored = { day: '2026-12-03', seconds: 3600, bonusMin: 0 };
    const mine = { day: '2026-12-03', seconds: 600, bonusMin: 15 };
    expect(combineForDay('2026-12-03', stored, mine)).toEqual({ day: '2026-12-03', seconds: 3600, bonusMin: 15 });
    // A record of another day (yesterday's, or one written while the clock was wrong) counts for nothing today.
    expect(combineForDay('2026-12-03', { day: '2026-12-04', seconds: 9, bonusMin: 0 }, mine)).toEqual(mine);
    expect(combineForDay('2026-12-03', null, undefined)).toEqual({ day: '2026-12-03', seconds: 0, bonusMin: 0 });
  });
});
