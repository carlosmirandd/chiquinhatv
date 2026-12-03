/**
 * Bedtime controller: reads the parent's bedtime settings against the viewer's local clock.
 *
 * - wind-down: tune the calm bedtime channel once, when the phase starts (the child may still zap among kids
 *   channels afterwards — predictable, not punitive);
 * - off: the kids module turns the TV off with reason 'bedtime' (see kids.ts → enforcePower);
 * - wake: back to the channel the child was watching before the wind-down, if nobody changed it meanwhile.
 *
 * A grown-up can pause bedtime until the next wake time ("Ligar a TV agora" / "Pular hoje"); the pause is kept in
 * localStorage so a reload does not undo it.
 */
import type { AppContext } from '../../app/context';
import { isKidsChannel } from '../../data/grade';
import { storage } from '../../state/store';
import { localTimeZone } from '../../core/time';
import type { Channel } from '../../types';
import { activeOverride, msUntilOff, overrideUntil, phaseAt, type BedtimePhase } from './bedtimeLogic';

const OVERRIDE_KEY = 'chiquinhatv:kids:bedtime-override';
const BEFORE_KEY = 'chiquinhatv:kids:before-bedtime';

export interface BedtimeStatus {
  /** Kids mode is on and bedtime is enabled. */
  active: boolean;
  /** Phase by the clock (whether or not it is enforced). */
  phase: BedtimePhase;
  /** A grown-up paused bedtime until this instant (epoch ms), or null. */
  pausedUntil: number | null;
  /** What is enforced: the clock phase, or 'day' when inactive or paused. */
  effective: BedtimePhase;
}

export class BedtimeController {
  /** Last clock phase seen while active (undefined = not tracking), to fire channel effects once per change. */
  private lastPhase: BedtimePhase | undefined;
  private readonly timeZone = localTimeZone();
  /** The stored pause, kept in memory (read on every tick). */
  private override: unknown = storage.read<unknown>(OVERRIDE_KEY, null);

  constructor(private readonly ctx: AppContext) {}

  status(now: number = this.ctx.now()): BedtimeStatus {
    const s = this.ctx.store.get();
    const active = s.kids && s.bedtime.enabled;
    const phase = phaseAt(now, s.bedtime, this.timeZone);
    const pausedUntil = active ? activeOverride(this.override, now) : null;
    return { active, phase, pausedUntil, effective: active && !pausedUntil ? phase : 'day' };
  }

  /** Milliseconds until the TV sleeps, while the wind-down is being enforced. */
  msToOff(now: number = this.ctx.now()): number | null {
    const st = this.status(now);
    if (st.effective !== 'winddown') return null;
    return msUntilOff(now, this.ctx.store.get().bedtime, this.timeZone);
  }

  /** Skip bedtime until the next wake time (and go back to the channel from before the wind-down). Returns that instant. */
  pause(now: number = this.ctx.now()): number {
    const until = overrideUntil(now, this.ctx.store.get().bedtime, this.timeZone);
    this.override = { until };
    storage.write(OVERRIDE_KEY, this.override);
    if (this.ctx.grade.loaded) this.restoreChannel();
    return until;
  }

  /** Cancel a pause: the clock phase applies again right away (inside the wind-down, the calm channel is tuned). */
  resume(now: number = this.ctx.now()): void {
    this.override = null;
    storage.remove(OVERRIDE_KEY);
    this.lastPhase = undefined;
    this.update(now);
  }

  /** Channel effects of phase changes. Called every tick once the grade is loaded. */
  update(now: number = this.ctx.now()): void {
    const st = this.status(now);
    if (!st.active) {
      this.lastPhase = undefined;
      return;
    }
    if (!this.ctx.grade.loaded) return;
    const prev = this.lastPhase;
    this.lastPhase = st.phase;
    // While paused nothing moves; the phase is still tracked so the end of the pause does not re-trigger it.
    if (st.pausedUntil || prev === st.phase) return;
    if (st.phase === 'winddown' && prev !== 'off') this.enterWindDown();
    else if (st.phase === 'day') this.restoreChannel();
  }

  /** The configured bedtime channel, or any kids channel tagged 'bedtime'. */
  bedtimeChannel(): Channel | undefined {
    const { grade, store } = this.ctx;
    const configured = grade.channel(store.get().bedtime.channelId);
    if (configured && isKidsChannel(configured)) return configured;
    return grade.channels().find((c) => isKidsChannel(c) && c.tags?.includes('bedtime'));
  }

  private enterWindDown(): void {
    const target = this.bedtimeChannel();
    const current = this.ctx.store.get().channelId;
    if (!target || current === target.id) return;
    storage.write(BEFORE_KEY, { channelId: current, bedtimeChannelId: target.id });
    this.ctx.tune(target.id);
  }

  private restoreChannel(): void {
    const saved = storage.read<{ channelId?: unknown; bedtimeChannelId?: unknown } | null>(BEFORE_KEY, null);
    if (!saved) return;
    storage.remove(BEFORE_KEY);
    const { grade, store } = this.ctx;
    // Somebody picked another channel during the evening: respect it.
    if (store.get().channelId !== saved.bedtimeChannelId) return;
    const channel = typeof saved.channelId === 'string' ? grade.channel(saved.channelId) : undefined;
    if (channel && this.ctx.canTune(channel)) this.ctx.tune(channel.id);
  }
}
