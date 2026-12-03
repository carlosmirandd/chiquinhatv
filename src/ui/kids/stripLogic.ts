/**
 * "Agora → Depois" strip logic (DOM-free, unit tested): the visual timer and the gentle transition cues.
 *
 * The timer works like the visual timers used with autistic children (a disc that empties as time passes):
 * one full ring = 60 minutes, so a long program simply shows a full ring until its last hour.
 */
import type { BedtimePhase } from './bedtimeLogic';

/** A full ring represents one hour. */
export const RING_SCALE_MS = 60 * 60_000;
/** First cue: 5 minutes before the change. */
export const CUE_SOON_MS = 5 * 60_000;
/** Second cue: 1 minute before the change. */
export const CUE_NOW_MS = 60_000;

/** Minutes left, rounded up (59 s → 1), never negative. */
export function minutesLeft(ms: number): number {
  return Math.max(0, Math.ceil(ms / 60_000));
}

/** Filled part of the ring (0…1). */
export function ringFraction(ms: number, scale = RING_SCALE_MS): number {
  if (!(scale > 0) || !Number.isFinite(ms)) return 0;
  return Math.min(1, Math.max(0, ms / scale));
}

/** What the centre of the ring shows: "12" + "min", "2" + "h", or "1h05" with no unit. */
export function timerText(minutes: number): { value: string; unit: 'min' | 'h' | '' } {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return { value: String(m), unit: 'min' };
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? { value: `${h}h${String(rest).padStart(2, '0')}`, unit: '' } : { value: String(h), unit: 'h' };
}

export type CueKind = 'bedtime-now' | 'bedtime-soon' | 'next-now' | 'next-soon' | 'winddown';

export interface CueInput {
  /** Parent setting "Avisos de transição". */
  cues: boolean;
  /** Milliseconds until the current program ends (null = unknown / nothing on). */
  programLeftMs: number | null;
  /** A different program follows (consecutive airings of the same program are not a change for the child). */
  hasNext: boolean;
  /** Enforced bedtime phase (null when bedtime is not active). */
  phase: BedtimePhase | null;
  /** Milliseconds until the TV goes to sleep (null when not counting down). */
  msToOff: number | null;
}

/**
 * The one calm line shown under the cards. Bedtime is the bigger event, so its cues win; program cues come next;
 * the wind-down message fills the rest of the wind-down period. Cues only fire inside their 5-minute / 1-minute
 * windows, so the text changes at most a few times per program (no flashing).
 */
export function pickCue(input: CueInput): CueKind | null {
  if (input.phase === 'winddown' && input.cues && input.msToOff !== null) {
    if (input.msToOff <= CUE_NOW_MS) return 'bedtime-now';
    if (input.msToOff <= CUE_SOON_MS) return 'bedtime-soon';
  }
  if (input.cues && input.hasNext && input.programLeftMs !== null) {
    if (input.programLeftMs <= CUE_NOW_MS) return 'next-now';
    if (input.programLeftMs <= CUE_SOON_MS) return 'next-soon';
  }
  if (input.phase === 'winddown') return 'winddown';
  return null;
}
