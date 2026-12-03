/**
 * What the parent-facing sheets (menu, settings) need from the kids module, without importing kids.ts
 * (keeps the dependency graph one-way: kids.ts → sheets).
 */
import type { AppContext } from '../../app/context';
import type { BedtimeController } from './bedtime';
import type { ScreenTimeController } from './screenTime';

export interface KidsApi {
  ctx: AppContext;
  bedtime: BedtimeController;
  screenTime: ScreenTimeController;
  /** Re-evaluate bedtime/limit right away (after a setting or a pause changed). */
  enforce(): void;
  /** Leave kids mode (the gate was already passed). Run inside the click handler: it may resume playback. */
  exit(): void;
  /** Turn kids mode on. */
  enter(): void;
  /**
   * "Ligar a TV agora": pause bedtime until the next wake time and/or grant 15 more minutes as needed, then power
   * on and go live. Run inside the click handler (playback needs the user gesture).
   */
  powerOnNow(): void;
}
