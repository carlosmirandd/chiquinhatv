import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../app/context';
import type { PlayerStatus } from '../../state/events';
import type { KidsSettings } from '../../state/store';
import { ScreenTimeController } from './screenTime';

const KEY = 'chiquinhatv:kids:screen-time';
const SP = 'America/Sao_Paulo';

let local: Map<string, string>;

beforeEach(() => {
  local = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  });
  vi.stubGlobal('window', { addEventListener: () => undefined });
  vi.stubGlobal('document', { addEventListener: () => undefined, hidden: false });
});

afterEach(() => vi.unstubAllGlobals());

/** One window of the app (a browser tab, the installed kids app…). They share localStorage. */
function openWindow(start: number, settings: Partial<KidsSettings> = {}) {
  const w = {
    now: start,
    playing: true,
    synced: true,
    kidsSettings: { dailyLimitMin: 60, tapBetweenPrograms: false, transitionCues: true, timeZone: SP, ...settings } as KidsSettings,
  };
  const ctx = {
    store: { get: () => ({ kids: true, kidsSettings: w.kidsSettings }) },
    player: {
      get isPoweredOn() {
        return true;
      },
      get playerStatus(): PlayerStatus {
        return w.playing ? 'playing' : 'paused';
      },
    },
    clock: {
      get isSynced() {
        return w.synced;
      },
    },
  } as unknown as AppContext;
  const st = new ScreenTimeController(ctx, () => w.now);
  /** Play for `seconds`, one tick per second. */
  const watch = (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      w.now += 1000;
      st.tick(w.now);
    }
  };
  return { w, st, watch };
}

const stored = () => JSON.parse(local.get(KEY) ?? 'null') as { day: string; seconds: number; bonusMin: number } | null;

describe('ScreenTimeController: one counter for every window of the app', () => {
  const t0 = Date.parse('2026-12-03T15:00:00-03:00');

  it('an older window does not bring back the time it saw when it opened', () => {
    const pwa = openWindow(t0);
    const tab = openWindow(t0);
    pwa.watch(10 * 60);
    tab.st.tick(tab.w.now); // the tab is opened now, at 10 minutes, then left in the background
    pwa.watch(50 * 60 + 5);
    pwa.st.flush();
    expect(pwa.st.overLimit()).toBe(true);
    // The child switches to the old tab: it reads the shared counter, so the limit applies there too.
    tab.w.now = pwa.w.now;
    expect(tab.st.overLimit()).toBe(true);
    // And if it plays a little before the TV turns off, the total grows instead of going back to 10 minutes.
    tab.watch(6);
    tab.st.flush();
    expect(stored()!.seconds).toBeGreaterThanOrEqual(3600);
    expect(pwa.st.overLimit()).toBe(true);
  });

  it('two windows playing side by side share one limit', () => {
    const a = openWindow(t0);
    const b = openWindow(t0);
    // (The first tick of a window only starts its count.)
    for (let i = 0; i < 30 * 60 + 1; i++) {
      a.watch(1);
      b.watch(1);
    }
    a.st.flush();
    b.st.flush();
    expect(stored()!.seconds).toBeGreaterThanOrEqual(3600 - 10);
    expect(a.st.overLimit()).toBe(true);
    expect(b.st.overLimit()).toBe(true);
  });

  it('a bonus granted in one window stays when another window saves its seconds', () => {
    const a = openWindow(t0);
    const b = openWindow(t0);
    a.watch(60 * 60 + 3);
    a.st.flush();
    expect(a.st.overLimit()).toBe(true);
    b.w.now = a.w.now;
    b.st.grant();
    expect(stored()!.bonusMin).toBeGreaterThanOrEqual(15);
    a.watch(10);
    a.st.flush();
    expect(stored()!.bonusMin).toBeGreaterThanOrEqual(15);
    expect(a.st.overLimit()).toBe(false);
    expect(a.st.remaining()).toBeGreaterThan(14 * 60);
  });

  it('a new day only starts a new counter; it never wipes the stored one by itself', () => {
    const a = openWindow(t0);
    a.watch(20 * 60 + 1);
    a.st.flush();
    const before = local.get(KEY);
    // Reading the counter (parent menu, enforce) on another day writes nothing.
    a.w.now = Date.parse('2026-12-04T10:00:00-03:00');
    a.w.playing = false;
    expect(a.st.today().seconds).toBe(0);
    a.st.tick(a.w.now);
    a.st.flush();
    expect(local.get(KEY)).toBe(before);
    // Back on the 3rd, the 20 minutes are still there.
    a.w.now = t0 + 21 * 60_000;
    expect(Math.floor(a.st.usedSeconds() / 60)).toBe(20);
  });

  it('keeps counting in memory when storage does not work', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => undefined,
    });
    const a = openWindow(t0);
    a.watch(60 * 60 + 6);
    a.st.flush();
    expect(a.st.overLimit()).toBe(true);
  });

  it('waits for the clock to be measured before saving (a device clock changed while the app was closed)', () => {
    const a = openWindow(Date.parse('2026-12-04T10:00:00-03:00'));
    local.set(KEY, JSON.stringify({ day: '2026-12-03', seconds: 3600, bonusMin: 0 }));
    a.w.synced = false;
    a.watch(8);
    a.st.flush();
    // Nothing written for the wrong day: the real day's counter is intact.
    expect(stored()).toEqual({ day: '2026-12-03', seconds: 3600, bonusMin: 0 });
    a.w.synced = true;
    a.w.now = Date.parse('2026-12-03T22:00:00-03:00');
    a.st.tick(a.w.now);
    expect(a.st.overLimit()).toBe(true);
  });

  it('keys the day by the zone saved with the kids settings, not the device zone', () => {
    // 23:30 in São Paulo is already the next day in Lisbon.
    const at = Date.parse('2026-12-03T23:30:00-03:00');
    expect(openWindow(at, { timeZone: SP }).st.today().day).toBe('2026-12-03');
    expect(openWindow(at, { timeZone: 'Europe/Lisbon' }).st.today().day).toBe('2026-12-04');
  });
});
