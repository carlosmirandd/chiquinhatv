import { describe, expect, it } from 'vitest';
import { desiredOffReason, isProgramChange, powerAction } from './powerLogic';

describe('desiredOffReason', () => {
  it('only applies in kids mode, bedtime first', () => {
    expect(desiredOffReason({ kids: false, bedtimeOff: true, overLimit: true })).toBeNull();
    expect(desiredOffReason({ kids: true, bedtimeOff: true, overLimit: true })).toBe('bedtime');
    expect(desiredOffReason({ kids: true, bedtimeOff: false, overLimit: true })).toBe('limit');
    expect(desiredOffReason({ kids: true, bedtimeOff: false, overLimit: false })).toBeNull();
  });
});

describe('powerAction', () => {
  it('turns the TV off when needed', () => {
    expect(powerAction(true, undefined, 'bedtime')).toBe('off');
    expect(powerAction(true, undefined, 'limit')).toBe('off');
    expect(powerAction(true, undefined, null)).toBe('none');
  });

  it('wakes the TV only for its own reasons', () => {
    expect(powerAction(false, 'bedtime', null)).toBe('wake');
    expect(powerAction(false, 'limit', null)).toBe('wake');
    expect(powerAction(false, 'sleep', null)).toBe('none');
    expect(powerAction(false, 'manual', null)).toBe('none');
    expect(powerAction(false, 'hold', null)).toBe('none'); // the child taps to continue
  });

  it('switches between kids reasons and takes over a pending hold', () => {
    expect(powerAction(false, 'limit', 'bedtime')).toBe('switch');
    expect(powerAction(false, 'bedtime', 'limit')).toBe('switch');
    expect(powerAction(false, 'hold', 'bedtime')).toBe('switch');
    expect(powerAction(false, 'hold', 'limit')).toBe('switch');
    expect(powerAction(false, 'bedtime', 'bedtime')).toBe('none');
  });

  it('never overrides the sleep timer or a manual power-off', () => {
    expect(powerAction(false, 'sleep', 'bedtime')).toBe('none');
    expect(powerAction(false, 'manual', 'limit')).toBe('none');
  });
});

describe('isProgramChange', () => {
  const a = { channelId: 'chiquinha-kids', start: 1000 };
  it('detects a new airing on the same channel', () => {
    expect(isProgramChange(a, { channelId: 'chiquinha-kids', start: 2000 })).toBe(true);
    expect(isProgramChange(a, { ...a })).toBe(false);
  });
  it('ignores zaps and the first slot', () => {
    expect(isProgramChange(a, { channelId: 'cantigas-ninar', start: 2000 })).toBe(false);
    expect(isProgramChange(null, a)).toBe(false);
    expect(isProgramChange(a, null)).toBe(false);
  });
});
