/**
 * The live engine against a fake YouTube IFrame player (no DOM library: the few DOM calls the engine makes are
 * stubbed). Time is fake: Date, performance.now and the timers move together with vi.advanceTimersByTimeAsync.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus, type AppEvents, type PlayerStatus } from '../state/events';
import { createStore, DEFAULT_STATE, type AppState } from '../state/store';
import type { Channel, Program } from '../types';
import { FailedVideos } from './failed';
import { LivePlayer } from './livePlayer';
import { PlayerState, type YTPlayerOptions } from './youtube';

// ----------------------------------------------------------------------------- fakes

class FakeElement {
  dataset: Record<string, string> = {};
  className = '';
  src = '';
  children: unknown[] = [];
  onerror: (() => void) | null = null;
  /** Height reported by getBoundingClientRect (the sticky header). */
  height = 0;
  private classes = new Set<string>();
  classList = {
    add: (c: string) => void this.classes.add(c),
    remove: (c: string) => void this.classes.delete(c),
    contains: (c: string) => this.classes.has(c),
  };
  constructor(readonly tag: string) {}
  append(...c: unknown[]): void {
    this.children.push(...c);
  }
  replaceChildren(...c: unknown[]): void {
    this.children = c;
  }
  getBoundingClientRect(): { height: number } {
    return { height: this.height };
  }
}

interface Load {
  videoId: string;
  startSeconds?: number;
  endSeconds?: number;
}

type Events = NonNullable<YTPlayerOptions['events']>;

class FakeYTPlayer {
  static instances: FakeYTPlayer[] = [];
  /** Called on every loadVideoById, to script errors, autoplay refusals… */
  static onLoad: (p: FakeYTPlayer, load: Load) => void = () => {};
  events: Events;
  state: number = PlayerState.UNSTARTED;
  /** What getVideoData() reports: the iframe's last word, which lags behind a zap when `reportOnLoad` is false. */
  reported = '';
  reportOnLoad = true;
  duration = 0;
  time = 0;
  loads: Load[] = [];
  calls: string[] = [];
  destroyed = false;

  constructor(
    readonly el: FakeElement,
    opts: YTPlayerOptions,
  ) {
    this.events = opts.events ?? {};
    FakeYTPlayer.instances.push(this);
  }
  /** The embed parameters the iframe was created with. */
  get params(): URLSearchParams {
    return new URLSearchParams(this.el.src.split('?')[1] ?? '');
  }
  loadVideoById(o: Load): void {
    this.loads.push(o);
    this.calls.push(`load ${o.videoId}`);
    this.state = PlayerState.UNSTARTED;
    if (this.reportOnLoad) this.reported = o.videoId;
    FakeYTPlayer.onLoad(this, o);
  }
  stopVideo(): void {
    this.calls.push('stop');
    this.state = PlayerState.CUED;
  }
  playVideo(): void {
    this.calls.push('play');
  }
  pauseVideo(): void {
    this.calls.push('pause');
  }
  seekTo(s: number): void {
    this.time = s;
  }
  mute(): void {}
  unMute(): void {}
  setVolume(): void {}
  getPlayerState(): number {
    return this.state;
  }
  getCurrentTime(): number {
    return this.time;
  }
  getDuration(): number {
    return this.duration;
  }
  getVideoData(): { video_id: string; title: string; author: string } {
    return { video_id: this.reported, title: '', author: '' };
  }
  getIframe(): unknown {
    return this.el;
  }
  destroy(): void {
    this.calls.push('destroy');
    this.destroyed = true;
  }

  // Test helpers: what the iframe sends.
  ready(): void {
    this.events.onReady?.({ target: this as never });
  }
  emitState(s: number): void {
    this.state = s;
    this.events.onStateChange?.({ target: this as never, data: s });
  }
  emitError(code: number): void {
    this.events.onError?.({ target: this as never, data: code });
  }
  autoplayBlocked(): void {
    this.events.onAutoplayBlocked?.({ target: this as never });
  }
}

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    writes: 0,
    getItem: (k: string) => data.get(k) ?? null,
    setItem(k: string, v: string) {
      this.writes++;
      data.set(k, v);
    },
    removeItem: (k: string) => void data.delete(k),
  };
}

// ----------------------------------------------------------------------------- grade

function program(id: string, durations: number[], live = false): Program {
  return {
    id,
    title: id,
    episodes: durations.map((d, i) => ({
      id: `${id}${i}`.padEnd(11, 'x').slice(0, 11),
      title: `${id} ${i}`,
      duration: d,
      live,
    })),
  };
}

function channel(id: string, programId: string, extra: Partial<Channel> = {}): Channel {
  return {
    id,
    number: 100,
    name: id,
    lang: 'pt',
    category: 'kids',
    timezone: 'UTC',
    fallback: programId,
    schedule: [{ days: 'daily', start: '00:00', end: '24:00', program: programId }],
    ...extra,
  };
}

/** 2026-12-02 10:00 UTC: with 600 s and 1200 s pools, an episode boundary. */
const T0 = Date.UTC(2026, 11, 2, 10, 0, 0);

// ----------------------------------------------------------------------------- harness

interface SetupOptions {
  programs: Record<string, Program>;
  channels: Channel[];
  channelId: string | null;
  t0?: number;
  withYT?: boolean;
}

function setup(o: SetupOptions) {
  vi.useFakeTimers();
  vi.setSystemTime(o.t0 ?? T0);
  FakeYTPlayer.instances = [];
  FakeYTPlayer.onLoad = () => {};

  const docListeners = new Map<string, (() => void)[]>();
  // The sticky, translucent app header (64 px) that covers the top of the page.
  const header = new FakeElement('header');
  header.height = 64;
  const doc = {
    hidden: false,
    head: new FakeElement('head'),
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) => (id === 'app-header' ? header : null),
    addEventListener: (type: string, fn: () => void) =>
      docListeners.set(type, [...(docListeners.get(type) ?? []), fn]),
  };
  type IOCallback = (entries: { intersectionRatio: number }[]) => void;
  const observers: FakeIO[] = [];
  class FakeIO {
    disconnected = false;
    constructor(
      readonly cb: IOCallback,
      readonly options: IntersectionObserverInit = {},
    ) {
      observers.push(this);
    }
    observe(): void {}
    disconnect(): void {
      this.disconnected = true;
    }
  }
  const resizeCallbacks: (() => void)[] = [];
  class FakeRO {
    constructor(cb: () => void) {
      resizeCallbacks.push(cb);
    }
    observe(): void {}
  }
  const ls = memoryStorage();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', {
    IntersectionObserver: FakeIO,
    ResizeObserver: FakeRO,
    YT: o.withYT === false ? undefined : { Player: FakeYTPlayer, PlayerState },
  });
  vi.stubGlobal('IntersectionObserver', FakeIO);
  vi.stubGlobal('ResizeObserver', FakeRO);
  vi.stubGlobal('location', { origin: 'http://localhost:5173' });
  vi.stubGlobal('localStorage', ls);

  const clock = { offset: 0 };
  const store = createStore<AppState>({ ...DEFAULT_STATE, consented: true, channelId: o.channelId });
  const bus = new EventBus<AppEvents>();
  const failed = new FailedVideos(() => Date.now());
  const host = new FakeElement('div');
  const player = new LivePlayer(host as unknown as HTMLElement, {
    store,
    bus,
    failed,
    channel: (id) => o.channels.find((c) => c.id === id),
    programs: () => o.programs,
    now: () => Date.now() + clock.offset,
  });

  const skipped: AppEvents['player:skipped'][] = [];
  const durations: AppEvents['player:duration'][] = [];
  const statuses: PlayerStatus[] = [];
  bus.on('player:skipped', (e) => skipped.push(e));
  bus.on('player:duration', (e) => durations.push(e));
  bus.on('player:status', (e) => statuses.push(e.status));

  return {
    player,
    store,
    failed,
    host,
    doc,
    header,
    observers,
    ls,
    clock,
    skipped,
    durations,
    statuses,
    get yt(): FakeYTPlayer {
      const p = FakeYTPlayer.instances.at(-1);
      if (!p) throw new Error('no YouTube player yet');
      return p;
    },
    /** Create the YouTube player and let it become ready. */
    async start(): Promise<void> {
      const done = player.init();
      await vi.advanceTimersByTimeAsync(0);
      this.yt.ready();
      await done;
    },
    /** Let `seconds` pass, with the app clock ticking once per second. */
    async run(seconds: number): Promise<void> {
      for (let i = 0; i < seconds; i++) {
        await vi.advanceTimersByTimeAsync(1000);
        player.tick();
      }
    },
    /** What the (current) visibility observer reports. */
    visible(ratio: number): void {
      observers
        .filter((x) => !x.disconnected)
        .at(-1)
        ?.cb([{ intersectionRatio: ratio }]);
    },
    resizeHeader(height: number): void {
      header.height = height;
      for (const cb of resizeCallbacks) cb();
    },
    tabHidden(hidden: boolean): void {
      doc.hidden = hidden;
      for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    },
    loadsOf(id: string): number {
      return FakeYTPlayer.instances.flatMap((p) => p.loads).filter((l) => l.videoId === id).length;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ----------------------------------------------------------------------------- tests

describe('LivePlayer: a channel where nothing can play', () => {
  it('stops on the "no signal" screen instead of loading broken videos forever', async () => {
    const h = setup({
      programs: { a: program('a', [600, 600]) },
      channels: [channel('a', 'a')],
      channelId: 'a',
    });
    FakeYTPlayer.onLoad = (p) => void setTimeout(() => p.emitError(150), 100);
    await h.start();
    await h.run(10);

    // Each video is tried once, then the slot is known to be unplayable on this device.
    expect(h.yt.loads).toHaveLength(2);
    expect(h.skipped).toHaveLength(2);
    expect(h.ls.writes).toBe(2);
    expect(h.player.playerStatus).toBe('error');
    expect(h.host.dataset.status).toBe('error');

    // It looks again as soon as the failed list changes.
    h.failed.clear();
    await h.run(1);
    expect(h.yt.loads).toHaveLength(3);
  });

  it('is not turned into "tap to watch" by an autoplay refusal of the broken video', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    FakeYTPlayer.onLoad = (p) => {
      p.autoplayBlocked();
      setTimeout(() => p.emitError(100), 100);
    };
    await h.start();
    await h.run(5);
    expect(h.yt.loads).toHaveLength(1);
    expect(h.statuses).not.toContain('blocked');
    expect(h.player.playerStatus).toBe('error');
  });

  it('never loads a slot that is already known to be unplayable', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    h.failed.add('a0xxxxxxxxx', true);
    await h.start();
    await h.run(5);
    expect(h.yt.loads).toHaveLength(0);
    expect(h.player.slot?.unplayable).toBe(true);
    expect(h.player.playerStatus).toBe('error');
  });

  it('does not resume the stopped video under the "no signal" screen on "back to live"', async () => {
    const h = setup({
      programs: { a: program('a', [600, 600]) },
      channels: [channel('a', 'a')],
      channelId: 'a',
    });
    FakeYTPlayer.onLoad = (p) => void setTimeout(() => p.emitError(150), 100);
    await h.start();
    await h.run(10);
    expect(h.player.playerStatus).toBe('error');
    const calls = h.yt.calls.length;

    // Re-clicking the tuned channel in the guide, OK on the remote, "Ressincronizar"…
    h.player.goLive();
    expect(h.yt.calls.slice(calls)).not.toContain('play');
    expect(h.player.playerStatus).toBe('error');
  });
});

describe('LivePlayer: stand-ins shorter than the broken slot', () => {
  it('reloads the next piece instead of showing an intermission until the slot ends', async () => {
    const progs = { streams: program('streams', [0], true), mixes: program('mixes', [1800]) };
    const lofi = channel('lofi', 'mixes', {
      schedule: [{ days: 'daily', start: '09:00', end: '12:00', program: 'streams' }],
    });
    const h = setup({
      programs: progs,
      channels: [lofi],
      channelId: 'lofi',
      t0: Date.UTC(2026, 11, 2, 9, 0, 0),
    });
    h.failed.add('streams0xxx', true);
    await h.start();
    expect(h.yt.loads).toEqual([{ videoId: 'mixes0xxxxx', startSeconds: 0, endSeconds: 1800 }]);
    h.yt.emitState(PlayerState.PLAYING);
    await h.run(1799);
    h.yt.emitState(PlayerState.ENDED);
    await h.run(2);
    expect(h.statuses).not.toContain('intermission');
    expect(h.yt.loads).toHaveLength(2);
    expect(h.yt.loads[1]).toEqual({ videoId: 'mixes0xxxxx', startSeconds: 0, endSeconds: 1800 });
  });
});

describe('LivePlayer: the YouTube player cannot be created', () => {
  it('keeps the error screen when the IFrame API is blocked', async () => {
    const h = setup({
      programs: { a: program('a', [600]) },
      channels: [channel('a', 'a')],
      channelId: 'a',
      withYT: false,
    });
    const done = h.player.init();
    const script = h.doc.head.children[0] as FakeElement;
    script.onerror?.();
    await expect(done).rejects.toThrow();
    expect(h.player.playerStatus).toBe('error');
    await h.run(2);
    expect(h.player.playerStatus).toBe('error');
    expect(h.host.dataset.status).toBe('error');
  });

  it('gives up waiting for an embed that never gets ready, and recovers if it does later', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    const done = h.player.init().then(
      () => 'ready',
      () => 'failed',
    );
    await h.run(25);
    await expect(done).resolves.toBe('failed');
    expect(h.player.playerStatus).toBe('error');
    expect(h.host.dataset.status).toBe('error');
    // The error screen's Retry reloads the page when there is no usable player.
    expect(h.player.iframe).toBeNull();

    h.yt.ready();
    expect(h.host.classList.contains('has-player')).toBe(true);
    expect(h.yt.loads).toHaveLength(1);
    expect(h.player.playerStatus).toBe('tuning');
  });
});

describe('LivePlayer: stalls', () => {
  it('waits for the tap while autoplay is blocked (no reloads, no skips)', async () => {
    const h = setup({
      programs: { a: program('a', [600, 600]) },
      channels: [channel('a', 'a')],
      channelId: 'a',
    });
    FakeYTPlayer.onLoad = (p) => void setTimeout(() => p.autoplayBlocked(), 50);
    await h.start();
    await h.run(120);
    expect(h.yt.loads).toHaveLength(1);
    expect(h.skipped).toHaveLength(0);
    expect(h.player.playerStatus).toBe('blocked');

    // The tap starts a fresh wait: buffering after a long block is not a stall.
    h.player.goLive();
    h.yt.emitState(PlayerState.BUFFERING);
    await h.run(10);
    expect(h.skipped).toHaveLength(0);
    expect(h.yt.loads).toHaveLength(1);
    h.yt.emitState(PlayerState.PLAYING);
    expect(h.player.playerStatus).toBe('playing');
  });

  it('retries a stalled video once, then skips it for a stand-in', async () => {
    const h = setup({
      programs: { a: program('a', [600, 600]) },
      channels: [channel('a', 'a')],
      channelId: 'a',
    });
    // A real stall: the player starts loading and keeps buffering.
    FakeYTPlayer.onLoad = (p) => void setTimeout(() => p.emitState(PlayerState.BUFFERING), 300);
    await h.start();
    const stalled = h.player.slot!.episode.id;
    await h.run(40);
    expect(h.loadsOf(stalled)).toBe(2);
    expect(h.skipped).toEqual([{ videoId: stalled, code: -1 }]);
    expect(h.yt.loads).toHaveLength(3);
    expect(h.yt.loads[2]!.videoId).not.toBe(stalled);
    expect(h.player.slot?.replaced?.id).toBe(stalled);
  });

  it('takes a load that never starts (no autoplay event) for a refused autoplay: tap to watch, no reload loop', async () => {
    const h = setup({
      programs: { a: program('a', [600, 600]) },
      channels: [channel('a', 'a')],
      channelId: 'a',
    });
    await h.start();
    // The fake player stays UNSTARTED after loadVideoById and YouTube sends no onAutoplayBlocked.
    await h.run(5);
    expect(h.player.playerStatus).toBe('tuning');
    await h.run(115);
    expect(h.player.playerStatus).toBe('blocked');
    expect(h.yt.loads).toHaveLength(1);
    expect(h.skipped).toHaveLength(0);
    expect(h.statuses.filter((s) => s === 'blocked')).toHaveLength(1);

    // The viewer's tap plays it.
    h.player.goLive();
    expect(h.yt.calls.at(-1)).toBe('play');
    h.yt.emitState(PlayerState.PLAYING);
    expect(h.player.playerStatus).toBe('playing');
  });

  it('also offers the tap when the player bounces from buffering back to unstarted', async () => {
    const h = setup({
      programs: { a: program('a', [600, 600]) },
      channels: [channel('a', 'a')],
      channelId: 'a',
    });
    FakeYTPlayer.onLoad = (p) => {
      setTimeout(() => p.emitState(PlayerState.BUFFERING), 500);
      setTimeout(() => p.emitState(PlayerState.UNSTARTED), 1500);
    };
    await h.start();
    await h.run(120);
    expect(h.player.playerStatus).toBe('blocked');
    expect(h.yt.loads.length).toBeLessThanOrEqual(2);
    expect(h.skipped).toHaveLength(0);
  });

  it('does not count the wait while the player is off-screen as a stall', async () => {
    const h = setup({
      programs: { a: program('a', [600, 600]) },
      channels: [channel('a', 'a')],
      channelId: 'a',
    });
    FakeYTPlayer.onLoad = (p) => void setTimeout(() => p.emitState(PlayerState.BUFFERING), 300);
    await h.start();
    h.visible(0.1);
    await h.run(60);
    expect(h.skipped).toHaveLength(0);
    expect(h.yt.loads).toHaveLength(1);
    // Back on screen: a fresh wait, not an instant skip.
    h.visible(1);
    await h.run(5);
    expect(h.skipped).toHaveLength(0);
  });

  it('does not take a clock correction for a stall', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    await h.start();
    await h.run(2);
    h.clock.offset = 20_000;
    await h.run(1);
    expect(h.yt.loads).toHaveLength(1);
  });
});

describe('LivePlayer: changing channel', () => {
  it('tunes the slot on "back to live" when nothing of ours is loaded, instead of playing what the iframe holds', async () => {
    const h = setup({
      programs: { a: program('a', [600]), b: program('b', [600]) },
      channels: [channel('a', 'a'), channel('b', 'b')],
      channelId: 'a',
    });
    await h.start();
    h.yt.emitState(PlayerState.PLAYING);
    // The player goes off-screen and the viewer zaps: the old channel is stopped, the new one waits to be visible.
    h.visible(0);
    h.store.set({ channelId: 'b' });
    const calls = h.yt.calls.length;
    h.player.goLive();
    // Not allowed to start off-screen: nothing plays (certainly not channel a's video still in the iframe).
    expect(h.yt.calls.slice(calls)).not.toContain('play');
    expect(h.player.playerStatus).toBe('tuning');
  });

  it('stops the old channel when the new one cannot start because the player is off-screen', async () => {
    const h = setup({
      programs: { a: program('a', [600]), b: program('b', [600]) },
      channels: [channel('a', 'a'), channel('b', 'b')],
      channelId: 'a',
    });
    await h.start();
    h.yt.emitState(PlayerState.PLAYING);
    h.visible(0.2);
    h.store.set({ channelId: 'b' });
    expect(h.yt.calls).toEqual(['load a0xxxxxxxxx', 'stop']);
    expect(h.player.playerStatus).toBe('tuning');
    h.visible(1);
    expect(h.yt.calls.at(-1)).toBe('load b0xxxxxxxxx');
  });

  it('stops the video when nothing is tuned any more', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    await h.start();
    h.yt.emitState(PlayerState.PLAYING);
    h.store.set({ channelId: null });
    expect(h.yt.calls).toEqual(['load a0xxxxxxxxx', 'stop']);
    expect(h.player.playerStatus).toBe('error');
    await h.run(2);
    expect(h.yt.calls).toEqual(['load a0xxxxxxxxx', 'stop']);
  });

  it('does not blame the new video for an error the previous one sent', async () => {
    const h = setup({
      programs: { a: program('a', [600]), b: program('b', [600]) },
      channels: [channel('a', 'a'), channel('b', 'b')],
      channelId: 'a',
    });
    await h.start();
    h.yt.duration = 321;
    h.yt.emitState(PlayerState.PLAYING);
    expect(h.durations).toEqual([{ videoId: 'a0xxxxxxxxx', duration: 321 }]);

    // Zap: the iframe has not processed the new video yet and still reports the old one.
    h.yt.reportOnLoad = false;
    h.store.set({ channelId: 'b' });
    expect(h.yt.calls.at(-1)).toBe('load b0xxxxxxxxx');
    h.yt.emitError(150);
    h.yt.emitState(PlayerState.PLAYING);
    expect(h.skipped).toHaveLength(0);
    expect(h.failed.has('b0xxxxxxxxx')).toBe(false);
    expect(h.durations).toHaveLength(1);

    // Once the iframe reports the new video, its own events count.
    h.yt.reported = 'b0xxxxxxxxx';
    h.yt.emitState(PlayerState.PLAYING);
    expect(h.durations.at(-1)).toEqual({ videoId: 'b0xxxxxxxxx', duration: 321 });
    h.yt.emitError(150);
    expect(h.skipped).toEqual([{ videoId: 'b0xxxxxxxxx', code: 150 }]);
  });
});

describe('LivePlayer: intermissions', () => {
  it('keeps the "up next" screen across a sheet, a hidden tab or a power cycle', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    await h.start();
    h.yt.emitState(PlayerState.PLAYING);
    await h.run(425);
    // Announced as 600 s, the video really ends at 425 s.
    h.yt.emitState(PlayerState.ENDED);
    expect(h.player.playerStatus).toBe('intermission');

    h.player.suspend('sheet');
    expect(h.player.playerStatus).toBe('standby');
    h.player.resume('sheet');
    expect(h.player.playerStatus).toBe('intermission');

    h.tabHidden(true);
    h.tabHidden(false);
    expect(h.player.playerStatus).toBe('intermission');

    h.player.powerOff('sleep');
    h.player.powerOn();
    expect(h.player.playerStatus).toBe('intermission');
    expect(h.yt.loads).toHaveLength(1);

    // The next episode loads on time.
    await h.run(176);
    expect(h.yt.loads).toHaveLength(2);
  });
});

describe('LivePlayer: autoplay refused (onAutoplayBlocked)', () => {
  it('offers "tap to watch" while the load is still waiting to play', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    FakeYTPlayer.onLoad = (p) => void setTimeout(() => p.autoplayBlocked(), 50);
    await h.start();
    await h.run(2);
    expect(h.yt.calls).toEqual(['load a0xxxxxxxxx', 'play']);
    expect(h.player.playerStatus).toBe('blocked');
  });

  it('does not restart a video stopped meanwhile (sheet, TV off, hidden tab) nor cover those screens', async () => {
    for (const interrupt of ['sheet', 'off', 'hidden'] as const) {
      const h = setup({
        programs: { a: program('a', [600]) },
        channels: [channel('a', 'a')],
        channelId: 'a',
      });
      await h.start();
      h.store.set({ muted: false });
      if (interrupt === 'sheet') h.player.suspend('sheet');
      else if (interrupt === 'off') h.player.powerOff('sleep');
      else h.tabHidden(true);
      const before = h.player.playerStatus;
      // The refusal of the earlier load arrives after the player was stopped.
      h.yt.autoplayBlocked();
      await vi.advanceTimersByTimeAsync(2000);
      expect(h.yt.calls).toEqual(['load a0xxxxxxxxx', 'stop']);
      expect(h.player.playerStatus).toBe(before);
      expect(h.store.get().muted).toBe(false);
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('keeps "tap to watch" when the refused video reports PAUSED before it ever played', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    FakeYTPlayer.onLoad = (p) => void setTimeout(() => p.autoplayBlocked(), 50);
    await h.start();
    await h.run(2);
    expect(h.player.playerStatus).toBe('blocked');
    h.yt.emitState(PlayerState.PAUSED);
    await h.run(3);
    expect(h.player.playerStatus).toBe('blocked');
    // Once it has played, a pause is the viewer's.
    h.player.goLive();
    h.yt.emitState(PlayerState.PLAYING);
    h.yt.emitState(PlayerState.PAUSED);
    expect(h.player.playerStatus).toBe('paused');
  });

  it('ignores the refusal once the player went off-screen before it arrived', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    await h.start();
    h.visible(0.2);
    h.yt.autoplayBlocked();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.yt.calls).toEqual(['load a0xxxxxxxxx']);
    expect(h.player.playerStatus).toBe('tuning');
  });
});

describe('LivePlayer: visibility below the sticky header', () => {
  it('measures the visible half below the translucent header, and follows its height', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    const live = () => h.observers.filter((x) => !x.disconnected);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.options.rootMargin).toBe('-64px 0px 0px 0px');
    expect(live()[0]!.options.threshold).toEqual([0, 0.5, 1]);

    h.resizeHeader(100);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.options.rootMargin).toBe('-100px 0px 0px 0px');
    // Same height again: the observer is kept.
    h.resizeHeader(100);
    expect(h.observers).toHaveLength(2);

    // The new observer drives playback.
    await h.start();
    h.visible(0.3);
    h.store.set({ channelId: null });
    h.store.set({ channelId: 'a' });
    expect(h.player.playerStatus).toBe('tuning');
    expect(h.yt.loads).toHaveLength(1);
    h.visible(0.8);
    expect(h.yt.loads).toHaveLength(2);
  });
});

describe('LivePlayer: captions preference', () => {
  it('re-creates the player with the documented caption parameters and re-tunes live', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    await h.start();
    const first = h.yt;
    expect(first.params.get('cc_load_policy')).toBe('0');
    expect(first.params.has('cc_lang_pref')).toBe(false);
    h.yt.emitState(PlayerState.PLAYING);
    await h.run(30);

    h.store.set({ captions: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(first.destroyed).toBe(true);
    expect(FakeYTPlayer.instances).toHaveLength(2);
    const second = h.yt;
    expect(second.params.get('cc_load_policy')).toBe('1');
    expect(second.params.get('cc_lang_pref')).toBe('pt');
    expect(h.host.classList.contains('has-player')).toBe(false);
    // Events of the old player no longer count.
    first.emitError(150);
    expect(h.skipped).toHaveLength(0);

    second.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.host.classList.contains('has-player')).toBe(true);
    expect(second.loads).toEqual([{ videoId: 'a0xxxxxxxxx', startSeconds: 30, endSeconds: 600 }]);
    expect(first.loads).toHaveLength(1);

    // Off again: one more player, with captions back to the default.
    h.store.set({ captions: false });
    await vi.advanceTimersByTimeAsync(0);
    h.yt.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeYTPlayer.instances).toHaveLength(3);
    expect(h.yt.params.get('cc_load_policy')).toBe('0');
  });

  it('applies a change made before the player got ready, once it is ready', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    const done = h.player.init();
    await vi.advanceTimersByTimeAsync(0);
    h.store.set({ captions: true });
    expect(FakeYTPlayer.instances).toHaveLength(1);
    h.yt.ready();
    await done;
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeYTPlayer.instances).toHaveLength(2);
    expect(h.yt.params.get('cc_load_policy')).toBe('1');
  });

  it('shows the error screen when the new player never gets ready', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    await h.start();
    h.store.set({ captions: true });
    await h.run(25);
    expect(h.player.playerStatus).toBe('error');
    expect(h.player.iframe).toBeNull();
  });
});

describe('LivePlayer: the viewer pauses (Pause key, Pause button)', () => {
  it('pauses what is playing and "Voltar ao vivo" rejoins the schedule at the live position', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    await h.start();
    h.yt.emitState(PlayerState.PLAYING);
    expect(h.player.playerStatus).toBe('playing');

    expect(h.player.pause()).toBe(true);
    expect(h.yt.calls.at(-1)).toBe('pause');
    h.yt.emitState(PlayerState.PAUSED);
    expect(h.player.playerStatus).toBe('paused');

    // A pause is never taken for a stall: no reload, no skip, no seek while it lasts.
    await h.run(60);
    expect(h.player.playerStatus).toBe('paused');
    expect(h.yt.loads).toHaveLength(1);
    expect(h.skipped).toHaveLength(0);
    expect(h.yt.calls.at(-1)).toBe('pause');

    // Back to live: the schedule moved on meanwhile.
    h.player.goLive();
    expect(h.yt.calls.at(-1)).toBe('play');
    expect(h.yt.time).toBeGreaterThanOrEqual(60);
    h.yt.emitState(PlayerState.PLAYING);
    expect(h.player.playerStatus).toBe('playing');
  });

  it('can pause a video that is still tuning in, and that pause is the viewer\'s (no "tap to watch", no skip)', async () => {
    const h = setup({
      programs: { a: program('a', [600, 600]) },
      channels: [channel('a', 'a')],
      channelId: 'a',
    });
    await h.start();
    expect(h.player.playerStatus).toBe('tuning');
    expect(h.player.pause()).toBe(true);
    h.yt.emitState(PlayerState.PAUSED);
    expect(h.player.playerStatus).toBe('paused');
    await h.run(60);
    expect(h.player.playerStatus).toBe('paused');
    expect(h.skipped).toHaveLength(0);
    expect(h.yt.loads).toHaveLength(1);
  });

  it('has nothing to pause before the player exists, while a sheet covers it, or with the TV off', async () => {
    const h = setup({ programs: { a: program('a', [600]) }, channels: [channel('a', 'a')], channelId: 'a' });
    expect(h.player.pause()).toBe(false);
    await h.start();
    h.yt.emitState(PlayerState.PLAYING);

    h.player.suspend('sheet');
    expect(h.player.pause()).toBe(false);
    h.player.resume('sheet');

    h.player.powerOff('manual');
    expect(h.player.pause()).toBe(false);
    expect(h.yt.calls).not.toContain('pause');
  });
});
