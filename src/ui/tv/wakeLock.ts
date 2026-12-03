/**
 * Screen Wake Lock: keeps the TV/tablet screen from dimming while a program is actually playing.
 *
 * Held only while the player status is 'playing' AND the page is visible; released when paused, off, in
 * standby or hidden. Browsers drop the lock themselves when the page is hidden, so it is re-acquired on
 * `visibilitychange`. Nothing else: no Media Session, no background audio.
 *
 * The browser API is injected, so the reconciliation logic is unit-tested with a fake (wakeLock.test.ts).
 */

export interface WakeLockSentinelLike {
  readonly released?: boolean;
  release(): Promise<void>;
  addEventListener?(type: 'release', listener: () => void): void;
}

export interface WakeLockLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

export class ScreenWakeLock {
  private wanted = false;
  private sentinel: WakeLockSentinelLike | null = null;
  private pending: Promise<void> | null = null;

  constructor(
    private readonly api: WakeLockLike | null,
    private readonly isVisible: () => boolean,
  ) {}

  /** The browser offers the Screen Wake Lock API. */
  get supported(): boolean {
    return !!this.api;
  }

  /** A lock is currently held. */
  get held(): boolean {
    return !!this.sentinel && !this.sentinel.released;
  }

  /** Ask for the lock (true) or let it go (false). Resolves when the change is applied. */
  setWanted(wanted: boolean): Promise<void> {
    this.wanted = wanted;
    return this.reconcile();
  }

  /** Re-evaluate after a visibility change (the browser releases the lock on hidden pages). */
  refresh(): Promise<void> {
    return this.reconcile();
  }

  private shouldHold(): boolean {
    return this.wanted && this.isVisible();
  }

  private async reconcile(): Promise<void> {
    if (!this.api) return;
    if (this.sentinel?.released) this.sentinel = null;

    if (this.shouldHold()) {
      if (this.sentinel || this.pending) return this.pending ?? undefined;
      this.pending = this.acquire().finally(() => {
        this.pending = null;
      });
      return this.pending;
    }

    const held = this.sentinel;
    this.sentinel = null;
    if (held && !held.released) {
      try {
        await held.release();
      } catch {}
    }
  }

  private async acquire(): Promise<void> {
    let lock: WakeLockSentinelLike;
    try {
      lock = await this.api!.request('screen');
    } catch {
      // Denied (battery saver, permissions policy, page not visible): simply go without it.
      return;
    }
    if (!this.shouldHold()) {
      // Things changed while the request was in flight.
      try {
        await lock.release();
      } catch {}
      return;
    }
    this.sentinel = lock;
    lock.addEventListener?.('release', () => {
      if (this.sentinel === lock) this.sentinel = null;
    });
  }
}
