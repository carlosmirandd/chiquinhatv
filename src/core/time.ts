/**
 * Timezone helpers built on Intl only (no dependencies).
 *
 * Schedules are written in a channel's own IANA timezone ("wall clock"), while instants are epoch
 * milliseconds. These helpers convert between the two, including across DST changes.
 */

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number;
  second: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = partsFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      weekday: 'short',
    });
    partsFormatters.set(timeZone, f);
  }
  return f;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of an instant in a timezone. */
export function zonedParts(ms: number, timeZone: string): ZonedParts {
  const out: ZonedParts = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0, weekday: 0 };
  for (const p of partsFormatter(timeZone).formatToParts(new Date(ms))) {
    switch (p.type) {
      case 'year':
        out.year = Number(p.value);
        break;
      case 'month':
        out.month = Number(p.value);
        break;
      case 'day':
        out.day = Number(p.value);
        break;
      case 'hour':
        out.hour = Number(p.value) % 24;
        break;
      case 'minute':
        out.minute = Number(p.value);
        break;
      case 'second':
        out.second = Number(p.value);
        break;
      case 'weekday':
        out.weekday = WEEKDAYS[p.value] ?? 0;
        break;
    }
  }
  return out;
}

/** Offset (ms) of a timezone at an instant: wall clock minus UTC. Brasília is -3h → -10_800_000. */
export function tzOffset(ms: number, timeZone: string): number {
  const p = zonedParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

const DAY_MS = 86_400_000;

/**
 * Epoch ms of a wall-clock time in a timezone. `minutes` may be 0…1440 (1440 = next midnight).
 * During a DST gap the time moves forward to the end of the gap (the switch itself: 02:30 on a 02:00 → 03:00 night
 * is 03:00); during an overlap the first occurrence wins. Both hold on either side of UTC, so a day that starts at
 * 01:00 because of a midnight switch starts on that day (never at 23:00 the day before), and later wall times never
 * map to earlier instants (schedule blocks inside a gap shrink to nothing instead of overlapping their neighbours).
 */
export function zonedToEpoch(year: number, month: number, day: number, minutes: number, timeZone: string): number {
  const local = Date.UTC(year, month - 1, day, 0, minutes);
  // The offsets in force a day before and a day after bracket any switch next to this wall time.
  const before = tzOffset(local - DAY_MS, timeZone);
  const after = tzOffset(local + DAY_MS, timeZone);
  // An offset `o` fits when the instant `local - o` really shows that offset. Two fits = overlap, none = gap.
  const offsets = before === after ? [before] : [before, after];
  const tried: number[] = [];
  let best: number | null = null;
  for (let i = 0; i < offsets.length; i++) {
    const o = offsets[i]!;
    const instant = local - o;
    tried.push(instant);
    const actual = tzOffset(instant, timeZone);
    if (actual === o) best = best === null ? instant : Math.min(best, instant);
    // A third offset in between (two switches in two days): try it too.
    else if (!offsets.includes(actual)) offsets.push(actual);
  }
  if (best !== null) return best;
  // Gap: the switch lies between the instants tried. Find it (to the second; only on the few gap times a year).
  let lo = Math.min(...tried);
  let hi = Math.max(...tried);
  const target = tzOffset(hi, timeZone);
  if (lo === hi || tzOffset(lo, timeZone) === target) return local - before;
  while (hi - lo > 1000) {
    const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
    if (tzOffset(mid, timeZone) === target) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** "YYYY-MM-DD" */
export function dateKey(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Calendar arithmetic on a plain date (no timezone involved). */
export function addDays(year: number, month: number, day: number, days: number): { year: number; month: number; day: number; weekday: number } {
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: d.getUTCDay() };
}

/** "06:30" → 390. "24:00" → 1440. Throws on malformed input. */
export function parseHHMM(value: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) throw new Error(`Invalid time "${value}" (expected HH:MM)`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) throw new Error(`Invalid time "${value}"`);
  return h * 60 + min;
}

/** The viewer's own timezone. */
export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

const clockFormatters = new Map<string, Intl.DateTimeFormat>();

/** "14:05" in the given (or the viewer's) timezone. */
export function formatClock(ms: number, locale: string, timeZone?: string): string {
  const key = `${locale}|${timeZone ?? ''}`;
  let f = clockFormatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
    clockFormatters.set(key, f);
  }
  return f.format(new Date(ms));
}

/** "1:02:03" or "12:03" */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`;
}

/** Start of the viewer's local day containing `ms` (epoch ms), in the viewer's timezone. */
export function startOfLocalDay(ms: number, timeZone: string = localTimeZone()): number {
  const p = zonedParts(ms, timeZone);
  return zonedToEpoch(p.year, p.month, p.day, 0, timeZone);
}
