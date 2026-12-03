/**
 * Bedtime logic (DOM-free, unit tested).
 *
 * A day on a 24-hour dial is split by three wall-clock times, in the viewer's own timezone:
 *
 *   windDownAt ──winddown──▶ offAt ──off──▶ wakeAt ──day──▶ windDownAt
 *
 * Any window may cross midnight (e.g. off 20:30 → wake 07:00). `windDownAt === offAt` simply means "no wind-down".
 */
import { addDays, parseHHMM, zonedParts, zonedToEpoch } from '../../core/time';

export type BedtimePhase = 'day' | 'winddown' | 'off';

export interface BedtimeTimes {
  /** "HH:MM": switch to the calm bedtime channel. */
  windDownAt: string;
  /** "HH:MM": the TV goes to sleep. */
  offAt: string;
  /** "HH:MM": the TV wakes up. */
  wakeAt: string;
}

const DAY_MIN = 1440;

/** "19:30" → 1170. "24:00" → 0. Null for malformed input (settings may come from old or edited storage). */
export function parseClock(value: string | undefined | null): number | null {
  if (typeof value !== 'string') return null;
  try {
    return parseHHMM(value) % DAY_MIN;
  } catch {
    return null;
  }
}

/** Minutes walking forward on the dial from `from` to `to` (0…1439). */
export function forward(from: number, to: number): number {
  return (((to - from) % DAY_MIN) + DAY_MIN) % DAY_MIN;
}

/** Is `minute` inside the circular window [start, end)? An empty window (start === end) contains nothing. */
export function inWindow(minute: number, start: number, end: number): boolean {
  return forward(start, minute) < forward(start, end);
}

/** Phase for a minute of the day (0…1439). */
export function phaseAtMinute(minute: number, times: BedtimeTimes): BedtimePhase {
  const wind = parseClock(times.windDownAt);
  const off = parseClock(times.offAt);
  const wake = parseClock(times.wakeAt);
  if (off === null || wake === null) return 'day';
  if (inWindow(minute, off, wake)) return 'off';
  if (wind !== null && inWindow(minute, wind, off)) return 'winddown';
  return 'day';
}

export type BedtimeIssue = 'invalid' | 'same' | 'order';

/**
 * Settings check used by the parent settings sheet:
 * - 'invalid': a time is malformed;
 * - 'same': wake time equals the off time (the TV would never sleep);
 * - 'order': the times are not in the order wind-down → off → wake (going forward from the wind-down time), or
 *   there is no daytime left at all.
 */
export function validateBedtime(times: BedtimeTimes): BedtimeIssue | null {
  const wind = parseClock(times.windDownAt);
  const off = parseClock(times.offAt);
  const wake = parseClock(times.wakeAt);
  if (wind === null || off === null || wake === null) return 'invalid';
  if (off === wake) return 'same';
  if (forward(wind, off) + forward(off, wake) >= DAY_MIN) return 'order';
  return null;
}

/** Minute of the day (0…1439) of an instant in a timezone. */
export function minuteOfDay(ms: number, timeZone: string): number {
  const p = zonedParts(ms, timeZone);
  return p.hour * 60 + p.minute;
}

export function phaseAt(ms: number, times: BedtimeTimes, timeZone: string): BedtimePhase {
  return phaseAtMinute(minuteOfDay(ms, timeZone), times);
}

/** The next instant strictly after `ms` when the wall clock in `timeZone` reads `hhmm` (DST-safe). */
export function nextOccurrence(ms: number, hhmm: string, timeZone: string): number | null {
  const minute = parseClock(hhmm);
  if (minute === null) return null;
  const p = zonedParts(ms, timeZone);
  for (let i = 0; i < 3; i++) {
    const d = addDays(p.year, p.month, p.day, i);
    const at = zonedToEpoch(d.year, d.month, d.day, minute, timeZone);
    if (at > ms) return at;
  }
  return null;
}

/** When the phase changes next, and to what. Null when the settings never change phase. */
export function nextTransition(ms: number, times: BedtimeTimes, timeZone: string): { at: number; phase: BedtimePhase } | null {
  const current = phaseAt(ms, times, timeZone);
  const candidates = [times.windDownAt, times.offAt, times.wakeAt]
    .map((v) => nextOccurrence(ms, v, timeZone))
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  for (const at of candidates) {
    const phase = phaseAt(at, times, timeZone);
    if (phase !== current) return { at, phase };
  }
  return null;
}

/** Milliseconds until the TV goes to sleep, or null when it is already off (or the settings are malformed). */
export function msUntilOff(ms: number, times: BedtimeTimes, timeZone: string): number | null {
  if (phaseAt(ms, times, timeZone) === 'off') return null;
  const at = nextOccurrence(ms, times.offAt, timeZone);
  return at === null ? null : at - ms;
}

/**
 * A grown-up paused bedtime: it lasts until the next wake time (so "skip bedtime tonight" ends tomorrow morning).
 * Falls back to 12 hours if the wake time is malformed.
 */
export function overrideUntil(ms: number, times: BedtimeTimes, timeZone: string): number {
  return nextOccurrence(ms, times.wakeAt, timeZone) ?? ms + 12 * 3_600_000;
}

/** Validate a stored override against the clock (expired, malformed or implausibly long → none). */
export function activeOverride(raw: unknown, ms: number): number | null {
  if (!raw || typeof raw !== 'object') return null;
  const until = (raw as { until?: unknown }).until;
  if (typeof until !== 'number' || !Number.isFinite(until)) return null;
  if (until <= ms || until - ms > 36 * 3_600_000) return null;
  return until;
}
