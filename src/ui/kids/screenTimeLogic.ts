/**
 * Daily screen-time accounting (DOM-free, unit tested).
 *
 * Only seconds in which a video is actually playing in kids mode are counted, per local calendar day of the viewer.
 * The record lives in localStorage only (`chiquinhatv:kids:screen-time`); nothing is sent anywhere.
 */
import { dateKey, zonedParts } from '../../core/time';

export interface ScreenTimeRecord {
  /** Local day "YYYY-MM-DD" the counter belongs to. */
  day: string;
  /** Seconds of video watched that day. */
  seconds: number;
  /** Extra minutes a grown-up granted that day ("+15 min"). */
  bonusMin: number;
}

/** Daily limits offered in the parent settings (0 = no limit). */
export const LIMIT_CHOICES = [0, 30, 45, 60, 90, 120] as const;

/** Minutes a grown-up grants with "Ligar a TV agora" after the limit. */
export const BONUS_MINUTES = 15;

/** Largest gap between two ticks still counted (a frozen tab or a clock jump must not eat the budget). */
export const MAX_STEP_SECONDS = 5;

export function localDayKey(ms: number, timeZone: string): string {
  const p = zonedParts(ms, timeZone);
  return dateKey(p.year, p.month, p.day);
}

/** Validate data read back from localStorage. */
export function sanitizeRecord(raw: unknown): ScreenTimeRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<Record<keyof ScreenTimeRecord, unknown>>;
  if (typeof r.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.day)) return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  return { day: r.day, seconds: num(r.seconds), bonusMin: Math.floor(num(r.bonusMin)) };
}

/** The record for `day`: the same one, or a fresh counter when the day changed. */
export function forDay(record: ScreenTimeRecord | null | undefined, day: string): ScreenTimeRecord {
  return record && record.day === day ? record : { day, seconds: 0, bonusMin: 0 };
}

/**
 * The counter of `day` from several copies of it — the one in localStorage (every window of the app adds to it) and
 * the one this window wrote last (in case storage reads back nothing): the highest count and bonus win. A copy of
 * another day counts for nothing.
 */
export function combineForDay(day: string, ...records: (ScreenTimeRecord | null | undefined)[]): ScreenTimeRecord {
  let out: ScreenTimeRecord = { day, seconds: 0, bonusMin: 0 };
  for (const r of records) {
    if (r && r.day === day) out = { day, seconds: Math.max(out.seconds, r.seconds), bonusMin: Math.max(out.bonusMin, r.bonusMin) };
  }
  return out;
}

/** Seconds elapsed between two ticks, clamped to [0, MAX_STEP_SECONDS]. */
export function stepSeconds(prevMs: number, nowMs: number, max = MAX_STEP_SECONDS): number {
  if (!prevMs || !Number.isFinite(prevMs) || !Number.isFinite(nowMs)) return 0;
  return Math.min(max, Math.max(0, (nowMs - prevMs) / 1000));
}

export function addWatched(record: ScreenTimeRecord | null | undefined, day: string, seconds: number): ScreenTimeRecord {
  const r = forDay(record, day);
  if (!(seconds > 0)) return r;
  return { ...r, seconds: r.seconds + seconds };
}

/** Seconds allowed today (Infinity without a limit). */
export function allowanceSeconds(limitMin: number, bonusMin = 0): number {
  if (!(limitMin > 0)) return Number.POSITIVE_INFINITY;
  return (limitMin + Math.max(0, bonusMin)) * 60;
}

/** Seconds left today (Infinity without a limit, never negative). */
export function remainingSeconds(record: ScreenTimeRecord, limitMin: number): number {
  return Math.max(0, allowanceSeconds(limitMin, record.bonusMin) - record.seconds);
}

export function isOverLimit(record: ScreenTimeRecord, limitMin: number): boolean {
  return limitMin > 0 && remainingSeconds(record, limitMin) <= 0;
}

/**
 * Grant extra time today so that at least `minutes` are left from now on (the counter may have run a little past
 * the limit before the TV turned off). Does nothing without a limit.
 */
export function grantBonus(record: ScreenTimeRecord | null | undefined, day: string, limitMin: number, minutes = BONUS_MINUTES): ScreenTimeRecord {
  const r = forDay(record, day);
  if (!(limitMin > 0)) return r;
  const over = Math.max(0, r.seconds - allowanceSeconds(limitMin, r.bonusMin));
  return { ...r, bonusMin: r.bonusMin + Math.ceil(over / 60) + minutes };
}

/** Whole minutes watched (for the parent menu). */
export function watchedMinutes(record: ScreenTimeRecord): number {
  return Math.floor(record.seconds / 60);
}
