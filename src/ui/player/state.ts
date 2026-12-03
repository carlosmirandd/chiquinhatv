/**
 * Pure view-state rules of the player area (no DOM, unit-tested):
 * which own screen may replace the video, which badge the panel shows, when "Ativar som" is offered,
 * the sleep-timer fade and the remote-control digits.
 *
 * The YouTube rule behind `screenFor`: our own screens exist ONLY while the player is stopped or not created.
 * For tuning (once the player exists), playing and paused the iframe is visible and nothing may cover it.
 */
import type { PowerReason } from '../../player/livePlayer';
import type { PlayerStatus } from '../../state/events';

export type ScreenKind =
  | 'consent'
  | 'loading'
  | 'off'
  | 'hold'
  | 'bedtime'
  | 'limit'
  | 'blocked'
  | 'error'
  | 'config-error'
  | 'standby'
  | 'intermission';

const STATUSES: readonly PlayerStatus[] = [
  'idle',
  'consent',
  'tuning',
  'playing',
  'paused',
  'blocked',
  'intermission',
  'error',
  'config-error',
  'off',
  'standby',
];

/** `#screen[data-status]` → PlayerStatus (unknown values count as idle). */
export function parseStatus(value: string | null | undefined): PlayerStatus {
  return STATUSES.includes(value as PlayerStatus) ? (value as PlayerStatus) : 'idle';
}

/** True while the YouTube iframe must be visible and uncovered. */
export function isVideoStatus(status: PlayerStatus, hasPlayer: boolean): boolean {
  if (status === 'playing' || status === 'paused') return true;
  return status === 'tuning' && hasPlayer;
}

/** The own screen drawn inside `#screen` for a status, or null when the video is showing. */
export function screenFor(
  status: PlayerStatus,
  hasPlayer: boolean,
  offReason?: PowerReason,
): ScreenKind | null {
  switch (status) {
    case 'consent':
      return 'consent';
    case 'idle':
      return 'loading';
    case 'tuning':
      // Before the player exists (YouTube API still loading) a quiet loading card; afterwards, the iframe.
      return hasPlayer ? null : 'loading';
    case 'playing':
    case 'paused':
      return null;
    case 'off':
      if (offReason === 'hold' || offReason === 'bedtime' || offReason === 'limit') return offReason;
      return 'off';
    case 'blocked':
    case 'error':
    case 'config-error':
    case 'standby':
    case 'intermission':
      return status;
  }
}

export type BadgeKind = 'live' | 'tuning' | 'paused' | 'break' | 'off' | 'standby' | 'nosignal';

/** Status pill of the now panel. Null = no pill (first-run consent, nothing tuned yet). */
export function badgeFor(status: PlayerStatus): BadgeKind | null {
  switch (status) {
    case 'playing':
    case 'blocked':
      return 'live';
    case 'tuning':
      return 'tuning';
    case 'paused':
      return 'paused';
    case 'intermission':
      return 'break';
    case 'off':
      return 'off';
    case 'standby':
      return 'standby';
    case 'error':
    case 'config-error':
      return 'nosignal';
    case 'consent':
    case 'idle':
      return null;
  }
}

/** Sound is effectively off: muted, or no user gesture yet (browsers only allow sound after one). */
export function soundIsOff(s: { muted: boolean; hadGesture: boolean }): boolean {
  return s.muted || !s.hadGesture;
}

/** The big "Ativar som" button is offered while the TV is on and the sound is off. */
export function offersUnmute(status: PlayerStatus, s: { muted: boolean; hadGesture: boolean }): boolean {
  return (
    soundIsOff(s) &&
    (status === 'tuning' || status === 'playing' || status === 'paused' || status === 'intermission')
  );
}

/** "Voltar ao vivo" makes sense only when the viewer paused inside the player. */
export function offersGoLive(status: PlayerStatus): boolean {
  return status === 'paused';
}

// ---------------------------------------------------------------------------------------------------------------
// Pause / Continue

/** What the Pause/Continue control does now: pause the video on screen, or rejoin live after a pause. */
export type PauseIntent = 'pause' | 'resume' | null;

/**
 * The viewer can always pause (YouTube rule, and the owner's): any visible video can be paused, and after a pause
 * (or a refused autoplay) "Continuar" rejoins the schedule live. Null while one of our own screens replaces it.
 */
export function pauseIntent(status: PlayerStatus, hasPlayer: boolean): PauseIntent {
  if (status === 'playing' || (status === 'tuning' && hasPlayer)) return 'pause';
  if (status === 'paused' || status === 'blocked') return 'resume';
  return null;
}

/** A media key: Pause-only, Play-only, or a Play/Pause toggle (keys.ts tells them apart). */
export type MediaKeyKind = 'play' | 'pause' | 'toggle';

/** Pause pauses, Play rejoins live after a pause, Play/Pause toggles; a key with nothing to do shows what's on. */
export function mediaKeyResult(kind: MediaKeyKind, intent: PauseIntent): 'pause' | 'resume' | 'info' {
  if (intent === 'pause' && kind !== 'play') return 'pause';
  if (intent === 'resume' && kind !== 'pause') return 'resume';
  return 'info';
}

/**
 * Statuses in which the player box may stick to the top on phones while the guide scrolls (video-like states).
 * Tall own screens (consent, off, errors) scroll normally.
 */
export function allowsSticky(status: PlayerStatus): boolean {
  return (
    status === 'tuning' ||
    status === 'playing' ||
    status === 'paused' ||
    status === 'blocked' ||
    status === 'intermission' ||
    status === 'standby'
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Sleep timer

/** Options of the sleep timer menu, in minutes (0 = off). */
export const SLEEP_CHOICES = [0, 15, 30, 60, 90] as const;
/** The sound fades out over the last 20 seconds before the TV turns off. */
export const SLEEP_FADE_MS = 20_000;

/** Volume multiplier at `now`: 1 until the fade starts, then linear down to 0 at `sleepAt`. */
export function sleepFadeFactor(now: number, sleepAt: number, fadeMs: number = SLEEP_FADE_MS): number {
  if (fadeMs <= 0) return now >= sleepAt ? 0 : 1;
  return Math.min(1, Math.max(0, (sleepAt - now) / fadeMs));
}

// ---------------------------------------------------------------------------------------------------------------
// Remote-control digits

/** "1" → "1––", "10" → "10–", "101" → "101" (channel numbers have 3 digits; longer input is shown as typed). */
export function padDigits(digits: string, width = 3): string {
  const clean = digits.replace(/\D/g, '');
  return clean + '–'.repeat(Math.max(0, width - clean.length));
}
