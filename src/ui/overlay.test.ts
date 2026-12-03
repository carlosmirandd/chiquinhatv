import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDismissTimer, tabTrapTarget } from './overlay';

describe('tabTrapTarget (Tab inside a modal sheet)', () => {
  // Tabbable items of a sheet, by document position; other numbers are other elements.
  const items = [10, 20, 30];
  const target = (active: number | null, backwards: boolean, inside = true) =>
    tabTrapTarget(items, active, backwards, inside, (item) => active !== null && item > active);

  it('wraps at both ends', () => {
    expect(target(30, false)).toBe(10);
    expect(target(10, true)).toBe(30);
  });

  it('lets the browser move between items', () => {
    expect(target(10, false)).toBeNull();
    expect(target(20, true)).toBeNull();
  });

  it('keeps focus in the sheet from an element that is not tabbable (the locked parental gate question)', () => {
    // Nothing tabbable after the question: Tab must not leave the sheet.
    expect(target(35, false)).toBe(10);
    // Nothing tabbable before it: Shift+Tab wraps to the end.
    expect(target(5, true)).toBe(30);
  });

  it('a non-tabbable element with items after it (a step title) is left to the browser', () => {
    expect(target(15, false)).toBeNull();
    expect(target(15, true)).toBeNull();
  });

  it('brings focus back from outside the sheet', () => {
    expect(target(99, false, false)).toBe(10);
    expect(target(99, true, false)).toBe(30);
    expect(target(null, false, false)).toBe(10);
  });

  it('does nothing without items', () => {
    expect(tabTrapTarget([], 1, false, true, () => false)).toBeNull();
  });
});

describe('createDismissTimer (toasts wait while pointed at or focused)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('expires after the duration', () => {
    const done = vi.fn();
    createDismissTimer(6000, done);
    vi.advanceTimersByTime(5999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledOnce();
  });

  it('pauses while held and resumes with the time that was left (at least a moment)', () => {
    const done = vi.fn();
    const timer = createDismissTimer(6000, done);
    vi.advanceTimersByTime(5000);
    timer.hold(true);
    vi.advanceTimersByTime(60_000);
    expect(done).not.toHaveBeenCalled();
    timer.hold(false);
    vi.advanceTimersByTime(1999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledOnce();
  });

  it('can be cancelled', () => {
    const done = vi.fn();
    const timer = createDismissTimer(1000, done);
    timer.cancel();
    timer.hold(false);
    vi.advanceTimersByTime(10_000);
    expect(done).not.toHaveBeenCalled();
  });
});
