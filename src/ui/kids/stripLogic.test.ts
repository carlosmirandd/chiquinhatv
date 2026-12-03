import { describe, expect, it } from 'vitest';
import { CUE_NOW_MS, CUE_SOON_MS, minutesLeft, pickCue, ringFraction, timerText, type CueInput } from './stripLogic';

describe('visual timer', () => {
  it('rounds minutes up', () => {
    expect(minutesLeft(0)).toBe(0);
    expect(minutesLeft(-5000)).toBe(0);
    expect(minutesLeft(1)).toBe(1);
    expect(minutesLeft(59_000)).toBe(1);
    expect(minutesLeft(60_000)).toBe(1);
    expect(minutesLeft(61_000)).toBe(2);
  });

  it('fills the ring up to one hour', () => {
    expect(ringFraction(30 * 60_000)).toBe(0.5);
    expect(ringFraction(3 * 3_600_000)).toBe(1);
    expect(ringFraction(-1)).toBe(0);
    expect(ringFraction(Number.NaN)).toBe(0);
  });

  it('formats the centre of the ring', () => {
    expect(timerText(12)).toEqual({ value: '12', unit: 'min' });
    expect(timerText(0)).toEqual({ value: '0', unit: 'min' });
    expect(timerText(60)).toEqual({ value: '1', unit: 'h' });
    expect(timerText(65)).toEqual({ value: '1h05', unit: '' });
    expect(timerText(180)).toEqual({ value: '3', unit: 'h' });
  });
});

describe('pickCue', () => {
  const base: CueInput = { cues: true, programLeftMs: 20 * 60_000, hasNext: true, phase: 'day', msToOff: null };

  it('stays quiet in the middle of a program', () => {
    expect(pickCue(base)).toBeNull();
  });

  it('announces the next program at 5 min and 1 min', () => {
    expect(pickCue({ ...base, programLeftMs: CUE_SOON_MS })).toBe('next-soon');
    expect(pickCue({ ...base, programLeftMs: CUE_SOON_MS - 1 })).toBe('next-soon');
    expect(pickCue({ ...base, programLeftMs: CUE_NOW_MS })).toBe('next-now');
    expect(pickCue({ ...base, programLeftMs: 0 })).toBe('next-now');
  });

  it('respects the parent setting and same-program continuations', () => {
    expect(pickCue({ ...base, cues: false, programLeftMs: 30_000 })).toBeNull();
    expect(pickCue({ ...base, hasNext: false, programLeftMs: 30_000 })).toBeNull();
  });

  it('shows the wind-down message, with bedtime cues taking priority', () => {
    const wind: CueInput = { ...base, phase: 'winddown', msToOff: 40 * 60_000 };
    expect(pickCue(wind)).toBe('winddown');
    expect(pickCue({ ...wind, programLeftMs: 2 * 60_000 })).toBe('next-soon');
    expect(pickCue({ ...wind, msToOff: 4 * 60_000, programLeftMs: 30_000 })).toBe('bedtime-soon');
    expect(pickCue({ ...wind, msToOff: 30_000 })).toBe('bedtime-now');
    // Without cues, only the calm wind-down message remains.
    expect(pickCue({ ...wind, cues: false, msToOff: 30_000 })).toBe('winddown');
  });
});
