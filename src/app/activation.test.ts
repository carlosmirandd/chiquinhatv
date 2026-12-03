import { describe, expect, it, vi } from 'vitest';
import { ACTIVATION_EVENTS, isActivationEvent, onFirstActivation } from './activation';

type Input = { type: string; key?: string; pointerType?: string; isTrusted?: boolean };

/** A window stand-in: records capture listeners and lets the test fire plain input objects at them. */
function fakeTarget() {
  const listeners = new Map<string, (e: Input) => void>();
  return {
    listeners,
    addEventListener: (type: string, fn: (e: Input) => void, capture?: boolean) => {
      expect(capture).toBe(true);
      listeners.set(type, fn);
    },
    removeEventListener: (type: string) => void listeners.delete(type),
    fire(e: Input) {
      listeners.get(e.type)?.(e);
    },
  };
}

describe('isActivationEvent (HTML activation-triggering input events)', () => {
  it('counts a lifted touch or pen, a mouse press, a click and keys other than Escape', () => {
    expect(isActivationEvent({ type: 'pointerup', pointerType: 'touch' })).toBe(true);
    expect(isActivationEvent({ type: 'pointerup', pointerType: 'pen' })).toBe(true);
    expect(isActivationEvent({ type: 'touchend' })).toBe(true);
    expect(isActivationEvent({ type: 'pointerdown', pointerType: 'mouse' })).toBe(true);
    expect(isActivationEvent({ type: 'mousedown' })).toBe(true);
    expect(isActivationEvent({ type: 'click' })).toBe(true);
    expect(isActivationEvent({ type: 'keydown', key: 'Enter' })).toBe(true);
  });

  it('does not count a touch going down (it may become a scroll), Escape, or synthetic events', () => {
    expect(isActivationEvent({ type: 'pointerdown', pointerType: 'touch' })).toBe(false);
    expect(isActivationEvent({ type: 'pointerup', pointerType: 'mouse' })).toBe(false);
    expect(isActivationEvent({ type: 'keydown', key: 'Escape' })).toBe(false);
    expect(isActivationEvent({ type: 'keydown', key: 'Enter', isTrusted: false })).toBe(false);
    expect(isActivationEvent({ type: 'scroll' })).toBe(false);
  });
});

describe('onFirstActivation', () => {
  it('waits for the touch to be lifted: a swipe that starts on the guide does not unlock sound', () => {
    const target = fakeTarget();
    const run = vi.fn();
    onFirstActivation(target, run, {});
    target.fire({ type: 'pointerdown', pointerType: 'touch' });
    target.fire({ type: 'keydown', key: 'Escape' });
    expect(run).not.toHaveBeenCalled();
    target.fire({ type: 'pointerup', pointerType: 'touch' });
    expect(run).toHaveBeenCalledTimes(1);
    // Runs once, then stops listening.
    target.fire({ type: 'click' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(target.listeners.size).toBe(0);
  });

  it('trusts the browser when it reports user activation', () => {
    const target = fakeTarget();
    const run = vi.fn();
    const userActivation = { hasBeenActive: false };
    onFirstActivation(target, run, { userActivation });
    // A tap: the browser grants activation on the way up, before dispatching pointerup.
    target.fire({ type: 'pointerdown', pointerType: 'touch' });
    expect(run).not.toHaveBeenCalled();
    target.fire({ type: 'click' }); // a synthetic click while not active does not count either
    expect(run).not.toHaveBeenCalled();
    userActivation.hasBeenActive = true;
    target.fire({ type: 'pointerup', pointerType: 'touch' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('listens to every activation-triggering event type, and can be stopped', () => {
    const target = fakeTarget();
    const run = vi.fn();
    const stop = onFirstActivation(target, run, {});
    expect([...target.listeners.keys()].sort()).toEqual([...ACTIVATION_EVENTS].sort());
    stop();
    expect(target.listeners.size).toBe(0);
  });
});
