/**
 * Screen-time controller: counts the seconds a video actually plays in kids mode, per day, and tells the kids module
 * when the daily limit is used up. Stored only in localStorage (`chiquinhatv:kids:screen-time`).
 * The remaining time is shown to grown-ups only (parent menu), never on the child-facing strip.
 *
 * One counter for every window of the app (the installed kids app, a browser tab, a second window): each window
 * keeps only the seconds it counted since its last save, and saves them by adding them to what is stored
 * (read-modify-write). Every check reads the stored counter, so an older window neither plays past the limit nor
 * writes back the total it saw when it opened.
 *
 * The day and the clock are the kids ones (kidsClock.ts): the real time in the zone the grown-up saved, never the
 * `?t=` demo shift, and not movable from the device settings while the app is open. Nothing is saved until the shared
 * clock was measured once (or a minute went by), so a device clock changed while the app was closed cannot file
 * the first seconds under another day.
 */
import type { AppContext } from '../../app/context';
import { localTimeZone } from '../../core/time';
import { storage } from '../../state/store';
import { kidsNow, routineZone } from './kidsClock';
import {
  combineForDay,
  grantBonus,
  isOverLimit,
  localDayKey,
  remainingSeconds,
  sanitizeRecord,
  stepSeconds,
  type ScreenTimeRecord,
} from './screenTimeLogic';

const KEY = 'chiquinhatv:kids:screen-time';
/** Write the counter at most this often while playing (and always when the page is hidden or closed). */
const SAVE_EVERY_MS = 5000;
/** Before the shared clock was measured, counted seconds stay in memory at most this long (monotonic ms). */
const UNMEASURED_GRACE_MS = 60_000;

export class ScreenTimeController {
  /** Seconds this window counted and has not saved yet, and the day they belong to. */
  private pending = 0;
  private pendingDay = '';
  /** What this window last saved (used when storage reads back nothing). */
  private saved: ScreenTimeRecord | null = null;
  private lastTick = 0;
  private lastSave = 0;
  private readonly deviceZone = localTimeZone();
  private readonly startedAt = performance.now();

  constructor(
    private readonly ctx: AppContext,
    private readonly clock: () => number = () => kidsNow(ctx),
  ) {
    const flush = () => this.flush();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) flush();
    });
  }

  /** Day of the counter ("YYYY-MM-DD") in the routine's zone (the one saved with the kids settings). */
  dayKey(now: number): string {
    return localDayKey(now, routineZone(this.ctx.store.get().kidsSettings, this.deviceZone));
  }

  /** The counter of `day` as saved by every window of the app (no unsaved seconds). */
  private savedFor(day: string): ScreenTimeRecord {
    return combineForDay(day, sanitizeRecord(storage.read<unknown>(KEY, null)), this.saved);
  }

  /** Today's counter: what every window saved, plus what this one counted since (a fresh one after midnight). */
  today(now: number = this.clock()): ScreenTimeRecord {
    const day = this.dayKey(now);
    const r = this.savedFor(day);
    return this.pending > 0 && this.pendingDay === day ? { ...r, seconds: r.seconds + this.pending } : r;
  }

  /** Called every second by the app clock. */
  tick(now: number = this.clock()): void {
    const { store, player } = this.ctx;
    const counting = store.get().kids && player.isPoweredOn && player.playerStatus === 'playing';
    const step = counting ? stepSeconds(this.lastTick, now) : 0;
    // Only consecutive playing ticks count: pauses, sheets and hidden tabs never leak into the budget.
    this.lastTick = counting ? now : 0;
    const day = this.dayKey(now);
    // Unsaved seconds of a day that is over no longer count against any limit.
    if (this.pendingDay !== day) {
      this.pending = 0;
      this.pendingDay = day;
    }
    if (step > 0) this.pending += step;
    if (this.pending > 0 && now - this.lastSave >= SAVE_EVERY_MS) this.flush(now);
  }

  limitMin(): number {
    return this.ctx.store.get().kidsSettings.dailyLimitMin;
  }

  /** Seconds watched today. */
  usedSeconds(now?: number): number {
    return this.today(now).seconds;
  }

  /** Seconds left today (Infinity without a limit). */
  remaining(now?: number): number {
    return remainingSeconds(this.today(now), this.limitMin());
  }

  overLimit(now?: number): boolean {
    return isOverLimit(this.today(now), this.limitMin());
  }

  /** "Ligar a TV agora" after the limit: at least 15 more minutes from now. */
  grant(now: number = this.clock()): void {
    this.flush(now, true);
    const day = this.dayKey(now);
    this.write(grantBonus(this.savedFor(day), day, this.limitMin()));
  }

  /** Add this window's unsaved seconds to the stored counter. `force` skips the wait for a measured clock. */
  flush(now: number = this.clock(), force = false): void {
    if (!(this.pending > 0)) return;
    if (this.pendingDay !== this.dayKey(now)) {
      this.pending = 0;
      return;
    }
    if (!force && !this.clockMeasured()) return;
    const base = this.savedFor(this.pendingDay);
    this.write({ ...base, seconds: base.seconds + this.pending });
    this.pending = 0;
    this.lastSave = now;
  }

  private write(record: ScreenTimeRecord): void {
    this.saved = record;
    storage.write(KEY, record);
  }

  private clockMeasured(): boolean {
    return this.ctx.clock.isSynced || performance.now() - this.startedAt >= UNMEASURED_GRACE_MS;
  }
}
