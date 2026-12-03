/**
 * Who turns the TV off and on in kids mode (DOM-free, unit tested).
 *
 * The engine (LivePlayer) has one power switch with a reason. Kids mode drives two reasons ('bedtime' and the daily
 * 'limit') plus 'hold' (tap between programs). Other modules own 'sleep' (sleep timer) and 'manual'; kids mode never
 * overrides those, except that bedtime/limit take over a pending 'hold' so the right screen is shown.
 */
import type { PowerReason } from '../../player/livePlayer';

/** Reasons kids mode enforces from the clock and the counter. */
export type KidsOffReason = 'bedtime' | 'limit';

/** What should keep the TV off right now in kids mode (bedtime beats the daily limit). */
export function desiredOffReason(input: { kids: boolean; bedtimeOff: boolean; overLimit: boolean }): KidsOffReason | null {
  if (!input.kids) return null;
  if (input.bedtimeOff) return 'bedtime';
  if (input.overLimit) return 'limit';
  return null;
}

/**
 * - 'off': the TV is on but must sleep;
 * - 'wake': it sleeps for a kids reason that no longer applies (wake time, new day, bonus, kids mode left…);
 * - 'switch': it sleeps for another kids reason (or a pending 'hold') and must show the desired one instead;
 * - 'none': nothing to do (including when the viewer turned it off with the sleep timer or by hand).
 */
export type PowerAction = 'none' | 'off' | 'wake' | 'switch';

export function powerAction(on: boolean, reason: PowerReason | undefined, desired: KidsOffReason | null): PowerAction {
  if (on) return desired ? 'off' : 'none';
  if (reason === 'bedtime' || reason === 'limit') {
    if (desired === reason) return 'none';
    return desired ? 'switch' : 'wake';
  }
  if (reason === 'hold') return desired ? 'switch' : 'none';
  return 'none';
}

/** The part of a slot that identifies one program airing on one channel. */
export interface AiringRef {
  channelId: string;
  start: number;
}

/**
 * "Tap between programs": true when a new airing started on the SAME channel (a zap is not a program change,
 * and the first slot after loading is not either).
 */
export function isProgramChange(prev: AiringRef | null, next: AiringRef | null): boolean {
  return !!prev && !!next && prev.channelId === next.channelId && prev.start !== next.start;
}
