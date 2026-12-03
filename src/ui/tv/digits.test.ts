import { describe, expect, it } from 'vitest';
import {
  cancelEntry,
  candidates,
  checkTimeout,
  DIGIT_TIMEOUT_MS,
  eraseDigit,
  IDLE,
  isCompleteMatch,
  pressDigit,
  pressEnter,
  type DigitEntry,
} from './digits';

const NUMBERS = [101, 102, 103, 104, 105, 106, 107, 201, 202, 301, 401, 900, 901];

/** Type several digits at t=0, 100, 200… and return the last step. */
function type(digits: string, numbers = NUMBERS, start: DigitEntry = IDLE) {
  let entry = start;
  let commit: number | null = null;
  [...digits].forEach((d, i) => {
    const step = pressDigit(entry, Number(d), numbers, i * 100);
    entry = step.entry;
    commit = step.commit;
  });
  return { entry, commit };
}

describe('candidates / isCompleteMatch', () => {
  it('lists the channel numbers starting with the typed digits', () => {
    expect(candidates('10', NUMBERS)).toHaveLength(7);
    expect(candidates('9', NUMBERS)).toEqual(['900', '901']);
    expect(candidates('', NUMBERS)).toEqual([]);
    expect(candidates('5', NUMBERS)).toEqual([]);
  });

  it('a complete match is a channel number that nothing else extends', () => {
    expect(isCompleteMatch('101', NUMBERS)).toBe(true);
    expect(isCompleteMatch('10', NUMBERS)).toBe(false);
    expect(isCompleteMatch('9', [9, 90])).toBe(false);
    expect(isCompleteMatch('4', [4, 401])).toBe(false);
    expect(isCompleteMatch('7', [7, 101])).toBe(true);
  });
});

describe('pressDigit', () => {
  it('accumulates digits and sets a 2.5 s deadline', () => {
    const step = pressDigit(IDLE, 1, NUMBERS, 1000);
    expect(step.commit).toBeNull();
    expect(step.entry).toEqual({ digits: '1', deadline: 1000 + DIGIT_TIMEOUT_MS });
    const next = pressDigit(step.entry, 0, NUMBERS, 1500);
    expect(next.entry).toEqual({ digits: '10', deadline: 1500 + DIGIT_TIMEOUT_MS });
  });

  it('commits at once when the typed number is a complete, unambiguous channel', () => {
    const { entry, commit } = type('201');
    expect(commit).toBe(201);
    expect(entry).toBe(IDLE);
  });

  it('does not auto-commit a unique prefix that is not a full channel number', () => {
    // Only 401 starts with "4", but the viewer may still be typing "401".
    const { entry, commit } = type('4');
    expect(commit).toBeNull();
    expect(entry.digits).toBe('4');
  });

  it('commits when the maximum of 3 digits is reached, even with no match', () => {
    const { entry, commit } = type('555');
    expect(commit).toBe(555);
    expect(entry).toBe(IDLE);
  });

  it('starts over when the previous entry already expired', () => {
    const stale: DigitEntry = { digits: '1', deadline: 500 };
    const step = pressDigit(stale, 2, NUMBERS, 600);
    expect(step.entry.digits).toBe('2');
  });

  it('ignores anything that is not a single digit', () => {
    const step = pressDigit(IDLE, 12, NUMBERS, 0);
    expect(step.entry).toBe(IDLE);
    expect(step.commit).toBeNull();
  });

  it('honours custom options', () => {
    const step = pressDigit(IDLE, 1, [], 0, { timeoutMs: 1000, maxDigits: 1 });
    expect(step.commit).toBe(1);
    const slow = pressDigit(IDLE, 1, [], 0, { timeoutMs: 1000 });
    expect(slow.entry.deadline).toBe(1000);
  });
});

describe('pressEnter / checkTimeout / eraseDigit / cancelEntry', () => {
  it('Enter commits what was typed, and does nothing when idle', () => {
    const { entry } = type('10');
    expect(pressEnter(entry)).toEqual({ entry: IDLE, commit: 10 });
    expect(pressEnter(IDLE)).toEqual({ entry: IDLE, commit: null });
  });

  it('commits after the timeout, not before', () => {
    const step = pressDigit(IDLE, 9, NUMBERS, 0);
    expect(checkTimeout(step.entry, DIGIT_TIMEOUT_MS - 1).commit).toBeNull();
    expect(checkTimeout(step.entry, DIGIT_TIMEOUT_MS)).toEqual({ entry: IDLE, commit: 9 });
    expect(checkTimeout(IDLE, 99_999).commit).toBeNull();
  });

  it('Backspace erases the last digit and restarts the timer', () => {
    const { entry } = type('10');
    const step = eraseDigit(entry, 5000);
    expect(step.entry).toEqual({ digits: '1', deadline: 5000 + DIGIT_TIMEOUT_MS });
    expect(step.commit).toBeNull();
    expect(eraseDigit(step.entry, 5100).entry).toBe(IDLE);
    expect(eraseDigit(IDLE, 0).entry).toBe(IDLE);
  });

  it('Back cancels without tuning', () => {
    expect(cancelEntry()).toEqual({ entry: IDLE, commit: null });
  });
});
