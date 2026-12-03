import { describe, expect, it } from 'vitest';
import { createBurstNotice } from './burst';

function harness(gap = 10_000) {
  let clock = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const shown: [number, number, boolean][] = [];
  const notify = createBurstNotice({
    gap,
    show: (count, summary) => shown.push([clock, count, summary]),
    now: () => clock,
    schedule: (fn, ms) => timers.push({ at: clock + ms, fn }),
  });
  const advance = (ms: number) => {
    const target = clock + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > target) break;
      timers.shift();
      clock = next.at;
      next.fn();
    }
    clock = target;
  };
  return { notify, advance, shown, timers };
}

describe('createBurstNotice', () => {
  it('shows a single event at once', () => {
    const h = harness();
    h.notify();
    expect(h.shown).toEqual([[0, 1, false]]);
    expect(h.timers).toHaveLength(0);
  });

  it('sums up a burst in one notice after the gap', () => {
    const h = harness();
    h.notify();
    h.advance(1000);
    h.notify();
    h.advance(1500);
    h.notify();
    h.notify();
    expect(h.shown).toEqual([[0, 1, false]]);
    h.advance(10_000);
    expect(h.shown).toEqual([
      [0, 1, false],
      [10_000, 3, true],
    ]);
  });

  it('never shows two notices less than `gap` apart', () => {
    const h = harness();
    for (let i = 0; i < 60; i++) {
      h.notify();
      h.advance(700);
    }
    h.advance(20_000);
    const times = h.shown.map(([at]) => at);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(10_000);
    expect(h.shown.reduce((sum, [, count]) => sum + count, 0)).toBe(60);
  });

  it('starts fresh once the gap is over', () => {
    const h = harness();
    h.notify();
    h.advance(12_000);
    h.notify();
    expect(h.shown).toEqual([
      [0, 1, false],
      [12_000, 1, false],
    ]);
  });
});
