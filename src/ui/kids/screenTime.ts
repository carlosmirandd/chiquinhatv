/**
 * Screen-time controller: counts the seconds a video actually plays in kids mode, per local day, and tells the
 * kids module when the daily limit is used up. Stored only in localStorage (`chiquinhatv:kids:screen-time`).
 * The remaining time is shown to grown-ups only (parent menu), never on the child-facing strip.
 */
import type { AppContext } from '../../app/context';
import { localTimeZone } from '../../core/time';
import { storage } from '../../state/store';
import {
  addWatched,
  forDay,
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

export class ScreenTimeController {
  private record: ScreenTimeRecord | null = sanitizeRecord(storage.read<unknown>(KEY, null));
  private lastTick = 0;
  private lastSave = 0;
  private dirty = false;
  private readonly timeZone = localTimeZone();

  constructor(private readonly ctx: AppContext) {
    const flush = () => this.flush();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) flush();
    });
  }

  /** Today's record (a fresh one after midnight). */
  today(now: number = this.ctx.now()): ScreenTimeRecord {
    const day = localDayKey(now, this.timeZone);
    const r = forDay(this.record, day);
    if (r !== this.record) {
      this.record = r;
      this.dirty = true;
    }
    return r;
  }

  /** Called every second by the app clock. */
  tick(now: number): void {
    const { store, player } = this.ctx;
    const counting = store.get().kids && player.isPoweredOn && player.playerStatus === 'playing';
    const step = counting ? stepSeconds(this.lastTick, now) : 0;
    // Only consecutive playing ticks count: pauses, sheets and hidden tabs never leak into the budget.
    this.lastTick = counting ? now : 0;
    const day = localDayKey(now, this.timeZone);
    if (step > 0) {
      this.record = addWatched(this.record, day, step);
      this.dirty = true;
    } else {
      this.today(now);
    }
    if (this.dirty && now - this.lastSave >= SAVE_EVERY_MS) this.flush(now);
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
  grant(now: number = this.ctx.now()): void {
    this.record = grantBonus(this.record, localDayKey(now, this.timeZone), this.limitMin());
    this.dirty = true;
    this.flush(now);
  }

  flush(now: number = this.ctx.now()): void {
    if (!this.dirty || !this.record) return;
    storage.write(KEY, this.record);
    this.dirty = false;
    this.lastSave = now;
  }
}
