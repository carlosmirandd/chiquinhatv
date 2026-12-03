/**
 * Time and time zone of the kids rules: bedtime, the daily screen-time counter and the parental-gate lockout.
 *
 * - Never the `?t=` demo shift (src/app/context.ts): what is saved for later (counter, lockout, bedtime pause) and
 *   what the rules enforce follow the real time, corrected against the server like every other clock of the app.
 * - Not movable from the device's settings while the app is open. The corrected clock (device clock + server offset)
 *   is followed while it runs with the monotonic clock (performance.now), and also when it moves because a server
 *   measurement changed the offset. When the device clock itself is stepped (set forward or back), the kids clock
 *   keeps counting monotonic time from the last reading it trusted, until a server measurement that started after
 *   the step vouches for the time again: either the offset now cancels the step (it was the child), or the device
 *   clock was right (NTP fixed it, or the device slept with the page open: the monotonic clock may stop during
 *   sleep). A step made offline is never taken: bedtime, the limit and the gate lockout fail safe.
 * - The zone is the one a grown-up saved with the kids settings (`kidsSettings.timeZone`), not the device's current
 *   zone, so changing the tablet's zone does not turn night into day either.
 *
 * The KidsClock class is pure (sources injected) and unit tested; `kidsNow(ctx)` is the app-wide instance.
 */
import type { Clock } from '../../core/clock';

/** Clocks may disagree by this much between two readings before it counts as a step (ms), as in core/clock.ts. */
export const KIDS_CLOCK_TOLERANCE = 2000;
/**
 * A measurement started up to this long before the reading that saw a step still counts as "after the step":
 * main.ts starts the resync in the same tick, just before the kids rules read the time (ms).
 */
const SAME_TICK = 100;

export interface KidsClockSource {
  /** Corrected clock (epoch ms): the device clock plus the server offset. */
  now(): number;
  /** The device clock alone (Date.now). */
  device(): number;
  /** Monotonic clock (ms). */
  mono(): number;
  /** Monotonic ms when the last successful server measurement started (-Infinity before the first one). */
  measuredSince(): number;
}

export class KidsClock {
  /** Last reading in which the corrected clock was trusted. */
  private anchor: { wall: number; mono: number } | null = null;
  /** Device and monotonic clocks at the previous reading (to see steps of the device clock). */
  private last: { device: number; mono: number } | null = null;
  /** Monotonic ms of the reading that saw the last step of the device clock not vouched for yet. */
  private stepAt: number | null = null;

  constructor(
    private readonly src: KidsClockSource,
    private readonly tolerance = KIDS_CLOCK_TOLERANCE,
  ) {}

  now(): number {
    const wall = this.src.now();
    const device = this.src.device();
    const mono = this.src.mono();
    const prev = this.last;
    this.last = { device, mono };
    if (prev && Math.abs(device - prev.device - (mono - prev.mono)) > this.tolerance) this.stepAt = mono;

    const a = this.anchor;
    if (!a) return this.trust(wall, mono);
    const expected = a.wall + (mono - a.mono);
    // Running with the monotonic clock (a step back the shared clock already compensated included).
    if (Math.abs(wall - expected) <= this.tolerance) return this.trust(wall, mono);
    // Moved without a step of the device clock: a server measurement changed the offset.
    if (this.stepAt === null) return this.trust(wall, mono);
    // A step of the device clock: only a measurement that started after it may vouch for the new time.
    if (this.src.measuredSince() >= this.stepAt - SAME_TICK) return this.trust(wall, mono);
    return expected;
  }

  private trust(wall: number, mono: number): number {
    this.anchor = { wall, mono };
    this.stepAt = null;
    return wall;
  }
}

const clocks = new WeakMap<Clock, KidsClock>();

/** Now (epoch ms) for the kids rules: the app's corrected clock, guarded as described above. */
export function kidsNow(ctx: { clock: Clock }): number {
  const clock = ctx.clock;
  let kids = clocks.get(clock);
  if (!kids) {
    kids = new KidsClock({
      now: () => clock.now(),
      device: () => Date.now(),
      mono: () => performance.now(),
      measuredSince: () => clock.measuredSince,
    });
    clocks.set(clock, kids);
  }
  return kids.now();
}

/** A zone name Intl understands ("America/Sao_Paulo"). */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Zone of the kids routine: the one saved with the kids settings, else `fallback` (the device's). */
export function routineZone(settings: { timeZone?: unknown }, fallback: string): string {
  return isTimeZone(settings.timeZone) ? settings.timeZone : fallback;
}
