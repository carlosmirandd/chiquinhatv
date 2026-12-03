/**
 * Channel number entry, like a TV remote: digits accumulate and the channel is tuned when
 * - OK/Enter is pressed;
 * - the typed number is a complete channel number that no other channel extends (typing "101" when there is
 *   no 1010–1019 commits at once; typing "10" waits, because 101…107 start with it);
 * - the maximum length is reached (3 digits);
 * - nothing else is typed for 2.5 s.
 *
 * A pure state machine: every function takes the current entry (+ the clock) and returns the next entry and,
 * when the entry ends with a number, the channel number to tune. The caller owns the timer.
 * See digits.test.ts.
 */

export const DIGIT_TIMEOUT_MS = 2500;
export const MAX_DIGITS = 3;

export interface DigitEntry {
  /** Digits typed so far ('' = idle). */
  readonly digits: string;
  /** Epoch ms at which the entry commits by itself, or null when idle. */
  readonly deadline: number | null;
}

export interface DigitStep {
  /** The next state. */
  readonly entry: DigitEntry;
  /** Channel number to tune now, or null (still typing, cancelled, nothing to do). */
  readonly commit: number | null;
}

export interface DigitOptions {
  timeoutMs?: number;
  maxDigits?: number;
}

export const IDLE: DigitEntry = Object.freeze({ digits: '', deadline: null });

const idle = (commit: number | null = null): DigitStep => ({ entry: IDLE, commit });

/** Channel numbers (as text) that start with the typed digits. */
export function candidates(digits: string, numbers: readonly number[]): string[] {
  if (!digits) return [];
  const out = new Set<string>();
  for (const n of numbers) {
    const s = String(n);
    if (s.startsWith(digits)) out.add(s);
  }
  return [...out];
}

/** True when `digits` is a channel number and typing more digits could not reach any other channel. */
export function isCompleteMatch(digits: string, numbers: readonly number[]): boolean {
  const list = candidates(digits, numbers);
  return list.length === 1 && list[0] === digits;
}

/** A digit (0–9) was pressed. `numbers` are the channel numbers that can be tuned right now. */
export function pressDigit(
  entry: DigitEntry,
  digit: number,
  numbers: readonly number[],
  now: number,
  opts: DigitOptions = {},
): DigitStep {
  if (!Number.isInteger(digit) || digit < 0 || digit > 9) return { entry, commit: null };
  const timeout = opts.timeoutMs ?? DIGIT_TIMEOUT_MS;
  const max = opts.maxDigits ?? MAX_DIGITS;
  // An entry whose deadline already passed (its timer was throttled) is stale: start over.
  const base = entry.deadline !== null && now >= entry.deadline ? '' : entry.digits;
  const digits = (base + String(digit)).slice(0, max);
  if (digits.length >= max || isCompleteMatch(digits, numbers)) return idle(Number(digits));
  return { entry: { digits, deadline: now + timeout }, commit: null };
}

/** OK / Enter: commit what was typed (nothing to do when idle). */
export function pressEnter(entry: DigitEntry): DigitStep {
  return entry.digits ? idle(Number(entry.digits)) : { entry, commit: null };
}

/** Backspace while typing: erase the last digit (erasing the only digit cancels the entry). */
export function eraseDigit(entry: DigitEntry, now: number, opts: DigitOptions = {}): DigitStep {
  if (!entry.digits) return { entry, commit: null };
  const digits = entry.digits.slice(0, -1);
  if (!digits) return idle();
  return { entry: { digits, deadline: now + (opts.timeoutMs ?? DIGIT_TIMEOUT_MS) }, commit: null };
}

/** Back / Escape: forget the typed digits. */
export function cancelEntry(): DigitStep {
  return idle();
}

/** Called when the timer fires: commits the typed number once its deadline has passed. */
export function checkTimeout(entry: DigitEntry, now: number): DigitStep {
  if (entry.digits && entry.deadline !== null && now >= entry.deadline) return idle(Number(entry.digits));
  return { entry, commit: null };
}
