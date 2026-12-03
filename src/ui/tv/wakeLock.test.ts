import { describe, expect, it } from 'vitest';
import { ScreenWakeLock, type WakeLockLike, type WakeLockSentinelLike } from './wakeLock';

class FakeSentinel implements WakeLockSentinelLike {
  released = false;
  private listeners: (() => void)[] = [];
  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    this.listeners.forEach((l) => l());
  }
  addEventListener(_type: 'release', listener: () => void): void {
    this.listeners.push(listener);
  }
  /** What the browser does when the page is hidden. */
  systemRelease(): void {
    void this.release();
  }
}

class FakeApi implements WakeLockLike {
  requests = 0;
  sentinels: FakeSentinel[] = [];
  deny = false;
  /** When set, requests stay pending until resolveAll(). */
  manual = false;
  private pending: (() => void)[] = [];

  request(): Promise<WakeLockSentinelLike> {
    this.requests++;
    if (this.deny) return Promise.reject(new Error('NotAllowedError'));
    const s = new FakeSentinel();
    this.sentinels.push(s);
    if (!this.manual) return Promise.resolve(s);
    return new Promise((resolve) => this.pending.push(() => resolve(s)));
  }

  resolveAll(): void {
    this.pending.splice(0).forEach((r) => r());
  }

  get active(): number {
    return this.sentinels.filter((s) => !s.released).length;
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('ScreenWakeLock', () => {
  it('holds the lock while wanted and visible, and releases it after', async () => {
    const api = new FakeApi();
    const lock = new ScreenWakeLock(api, () => true);
    await lock.setWanted(true);
    expect(api.requests).toBe(1);
    expect(lock.held).toBe(true);

    await lock.setWanted(true); // no duplicate requests
    expect(api.requests).toBe(1);

    await lock.setWanted(false);
    expect(lock.held).toBe(false);
    expect(api.active).toBe(0);
  });

  it('does not ask while the page is hidden, and re-acquires when it is visible again', async () => {
    const api = new FakeApi();
    let visible = false;
    const lock = new ScreenWakeLock(api, () => visible);
    await lock.setWanted(true);
    expect(api.requests).toBe(0);

    visible = true;
    await lock.refresh();
    expect(lock.held).toBe(true);

    // Hidden: the browser drops the lock by itself…
    visible = false;
    api.sentinels[0]!.systemRelease();
    await lock.refresh();
    expect(lock.held).toBe(false);

    // …and it comes back with the page.
    visible = true;
    await lock.refresh();
    expect(api.requests).toBe(2);
    expect(lock.held).toBe(true);
  });

  it('releases a lock that arrives after it stopped being wanted', async () => {
    const api = new FakeApi();
    api.manual = true;
    const lock = new ScreenWakeLock(api, () => true);
    const asked = lock.setWanted(true);
    await lock.setWanted(false); // paused while the request is in flight
    api.resolveAll();
    await asked;
    await flush();
    expect(lock.held).toBe(false);
    expect(api.active).toBe(0);
  });

  it('survives a denied request and works without the API', async () => {
    const api = new FakeApi();
    api.deny = true;
    const lock = new ScreenWakeLock(api, () => true);
    await expect(lock.setWanted(true)).resolves.toBeUndefined();
    expect(lock.held).toBe(false);

    const none = new ScreenWakeLock(null, () => true);
    expect(none.supported).toBe(false);
    await expect(none.setWanted(true)).resolves.toBeUndefined();
    expect(none.held).toBe(false);
  });
});
