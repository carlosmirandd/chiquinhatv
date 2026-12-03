import { describe, expect, it } from 'vitest';
import {
  HINT_KEY,
  HINT_MAX_VISITS,
  countVisit,
  finishHint,
  hintAllowedThisVisit,
  hintSuits,
  sanitizeHintRecord,
  type HintEnv,
} from './hintLogic';

const computer: HintEnv = { finePointer: true, kids: false, tvMode: false, consented: true };

describe('hint record', () => {
  it('uses the agreed storage key', () => {
    expect(HINT_KEY).toBe('chiquinhatv:hint:v1');
  });

  it('starts fresh from nothing or garbage', () => {
    for (const raw of [null, undefined, 'x', 42, true, [], {}])
      expect(sanitizeHintRecord(raw)).toEqual({ visits: 0, done: false });
    expect(sanitizeHintRecord({ visits: -3, done: 'yes' })).toEqual({ visits: 0, done: false });
    expect(sanitizeHintRecord({ visits: Number.NaN })).toEqual({ visits: 0, done: false });
    expect(sanitizeHintRecord({ visits: 2.7, done: true })).toEqual({ visits: 2, done: true });
  });

  it('is shown on the first visits only', () => {
    let record = sanitizeHintRecord(null);
    for (let i = 0; i < HINT_MAX_VISITS; i++) {
      expect(hintAllowedThisVisit(record)).toBe(true);
      record = countVisit(record);
    }
    expect(record.visits).toBe(HINT_MAX_VISITS);
    expect(hintAllowedThisVisit(record)).toBe(false);
  });

  it('is never shown again once closed or made obsolete by a channel change', () => {
    const record = finishHint(sanitizeHintRecord({ visits: 1 }));
    expect(record).toEqual({ visits: 1, done: true });
    expect(hintAllowedThisVisit(record)).toBe(false);
    expect(hintAllowedThisVisit(sanitizeHintRecord(JSON.parse(JSON.stringify(record))))).toBe(false);
  });
});

describe('hintSuits', () => {
  it('suits a computer (fine pointer) in the regular mode, after the consent', () => {
    expect(hintSuits(computer)).toBe(true);
  });

  it('never shows on touch screens, in kids mode, in TV mode or before the consent', () => {
    expect(hintSuits({ ...computer, finePointer: false })).toBe(false);
    expect(hintSuits({ ...computer, kids: true })).toBe(false);
    expect(hintSuits({ ...computer, tvMode: true })).toBe(false);
    expect(hintSuits({ ...computer, consented: false })).toBe(false);
  });
});
