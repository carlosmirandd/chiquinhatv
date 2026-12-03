/**
 * The live engine: keeps one YouTube player in sync with the scheduler, like a TV tuned to a channel.
 *
 * Rules (from the YouTube Required Minimum Functionality and Developer Policies):
 * - One player for the whole app; channels switch with loadVideoById.
 * - Nothing is ever drawn on top of the player. Our own screens (consent, TV off) replace the player area
 *   only while the player is stopped.
 * - Playback starts only while at least half of the player is visible, and never plays in the background
 *   (hidden tab → stop; back → re-tune at the live position).
 * - The viewer may pause inside the player; we never block it. We show "back to live" outside the player.
 * - Ads cannot be skipped: drift is corrected after they end.
 *
 * Every tick it asks the scheduler what is on air: a new episode → load it at the right second (with
 * endSeconds at the slot end, so the end screen never shows); same episode → correct drift.
 */
import { resolveSlot, type Programs } from '../core/schedule';
import type { AppEvents, PlayerStatus } from '../state/events';
import type { EventBus } from '../state/events';
import type { AppState, Store } from '../state/store';
import type { Channel, LiveSlot } from '../types';
import type { FailedVideos } from './failed';
import { loadYouTubeApi, PlayerState, YT_HOST, type YTPlayer } from './youtube';

export interface LivePlayerDeps {
  store: Store<AppState>;
  bus: EventBus<AppEvents>;
  failed: FailedVideos;
  channel(id: string): Channel | undefined;
  programs(): Programs;
  now(): number;
}

/** Seconds of drift tolerated before seeking (keyframe seeks are ~2 s early; ads push us late). */
const DRIFT_TOLERANCE = 6;
/** Seconds without reaching PLAYING before the load is retried, then the video is skipped. */
const STALL_RETRY = 15;
const STALL_SKIP = 35;

/** bedtime / sleep timer / daily screen-time limit / kids "tap to continue" between programs / manual. */
export type PowerReason = 'bedtime' | 'sleep' | 'limit' | 'hold' | 'manual';

export class LivePlayer {
  private player: YTPlayer | null = null;
  private ready = false;
  private loadedKey = '';
  /** Episode that ended before its slot: the player is stopped and our own "up next" screen is shown. */
  private endedKey = '';
  private loadedAt = 0;
  private retried = false;
  private playingConfirmed = false;
  private powered = true;
  private powerReason: PowerReason | undefined;
  private visible = true;
  private ticks = 0;
  private current: LiveSlot | null = null;
  private status: PlayerStatus = 'idle';
  private readonly mount: HTMLElement;
  private lastSlotKey = '';
  private retriedError = new Set<string>();
  /** Active reasons to keep the player stopped and hidden (e.g. an open modal sheet). */
  private holds = new Set<string>();

  constructor(
    private readonly host: HTMLElement,
    private readonly deps: LivePlayerDeps,
  ) {
    this.mount = document.createElement('div');
    this.mount.className = 'screen__iframe';
    host.append(this.mount);
    this.host.dataset.status = 'idle';

    const { store } = deps;
    store.select((s) => s.muted, () => this.applyAudio());
    store.select((s) => s.volume, () => this.applyAudio());
    store.select((s) => s.hadGesture, () => this.applyAudio());
    store.select((s) => s.captions, (on) => this.applyCaptions(on));
    store.select((s) => s.channelId, () => {
      this.retriedError.clear();
      this.sync(true);
    });

    // Autoplay only while at least half of the player is on screen.
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(
        (entries) => {
          const e = entries[entries.length - 1];
          if (!e) return;
          const wasVisible = this.visible;
          this.visible = e.intersectionRatio >= 0.5;
          if (this.visible && !wasVisible) this.sync(true);
        },
        { threshold: [0, 0.5, 1] },
      ).observe(host);
    }

    // No background play: stop when the page is hidden, re-tune live when it comes back.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.stop();
      else this.sync(true);
    });
  }

  /** Create the YouTube player. Call only after the viewer consented (privacy policy + YouTube Terms). */
  async init(): Promise<void> {
    if (this.player) return;
    const YT = await loadYouTubeApi();
    const s = this.deps.store.get();
    // Documented "existing iframe" route, so we can use the privacy-enhanced host (youtube-nocookie.com).
    const params = new URLSearchParams({
      enablejsapi: '1',
      origin: location.origin,
      autoplay: '0',
      controls: '0',
      disablekb: '1',
      fs: '0',
      rel: '0',
      playsinline: '1',
      iv_load_policy: '3',
      cc_load_policy: s.captions ? '1' : '0',
      cc_lang_pref: s.lang,
      hl: s.lang === 'pt' ? 'pt-BR' : 'en',
    });
    const iframe = document.createElement('iframe');
    iframe.id = 'yt-player';
    iframe.src = `${YT_HOST}/embed/${this.current?.episode.id ?? ''}?${params}`;
    iframe.title = 'YouTube';
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    // Keep remote-control keys with the app: the iframe is not in the Tab order.
    iframe.tabIndex = -1;
    this.mount.replaceChildren(iframe);

    await new Promise<void>((resolve) => {
      this.player = new YT.Player(iframe, {
        events: {
          onReady: () => {
            this.ready = true;
            this.applyAudio();
            resolve();
          },
          onStateChange: (e) => this.onState(e.data),
          onError: (e) => this.onError(e.data),
          onAutoplayBlocked: () => {
            this.deps.store.set({ muted: true });
            try {
              this.player?.mute();
              this.player?.playVideo();
            } catch {}
            // If even muted autoplay is refused (e.g. iOS Low Power Mode), the UI offers "tap to watch".
            setTimeout(() => {
              if (this.status !== 'playing') this.setStatus('blocked');
            }, 1500);
          },
        },
      });
    });
    this.host.classList.add('has-player');
    this.sync(true);
  }

  get slot(): LiveSlot | null {
    return this.current;
  }

  get playerStatus(): PlayerStatus {
    return this.status;
  }

  get isPoweredOn(): boolean {
    return this.powered;
  }

  get offReason(): PowerReason | undefined {
    return this.powerReason;
  }

  /** Seconds into the current video according to the player. */
  currentTime(): number {
    try {
      return this.player?.getCurrentTime() ?? 0;
    } catch {
      return 0;
    }
  }

  get iframe(): HTMLIFrameElement | null {
    try {
      return this.player?.getIframe() ?? null;
    } catch {
      return null;
    }
  }

  /** Called once per second by the app clock. */
  tick(): void {
    this.ticks++;
    this.sync(false);
  }

  /** Re-evaluate now (grade changed, failure, returned to the tab). */
  refresh(): void {
    this.sync(true);
  }

  /** "Back to live" / "tap to watch": must run inside a user gesture handler. */
  goLive(): void {
    const p = this.player;
    const slot = this.current;
    if (!p || !slot || !this.powered || this.holds.size) return;
    try {
      if (this.deps.store.get().hadGesture && !this.deps.store.get().muted) p.unMute();
      if (slot.episode.live) p.playVideo();
      else {
        p.seekTo(this.livePosition(slot), true);
        p.playVideo();
      }
    } catch {}
  }

  /** The TV goes dark (bedtime, sleep timer, screen-time limit). */
  powerOff(reason: PowerReason = 'manual'): void {
    if (!this.powered) {
      // Already off: only the reason (and therefore the off screen) changes, e.g. "tap to continue" → bedtime.
      if (reason !== this.powerReason) {
        this.powerReason = reason;
        this.deps.bus.emit('player:power', { on: false, reason });
      }
      return;
    }
    this.powered = false;
    this.powerReason = reason;
    this.stop();
    this.setStatus('off');
    this.deps.bus.emit('player:power', { on: false, reason });
  }

  /**
   * Stop and hide the video while something has to cover the player area (a modal sheet): YouTube does not
   * allow anything to be drawn over the player. Each token is released with resume(); the last one re-tunes live.
   */
  suspend(token: string): void {
    if (this.holds.has(token)) return;
    this.holds.add(token);
    if (this.holds.size > 1) return;
    if (this.player && this.powered) {
      this.stop();
      this.setStatus('standby');
    }
  }

  resume(token: string): void {
    if (!this.holds.delete(token) || this.holds.size) return;
    this.sync(true);
  }

  get isSuspended(): boolean {
    return this.holds.size > 0;
  }

  powerOn(): void {
    if (this.powered) return;
    this.powered = true;
    this.powerReason = undefined;
    this.deps.bus.emit('player:power', { on: true });
    this.sync(true);
  }

  // ---------------------------------------------------------------------------

  private stop(): void {
    this.loadedKey = '';
    this.endedKey = '';
    try {
      this.player?.stopVideo();
    } catch {}
  }

  private setStatus(status: PlayerStatus): void {
    this.host.dataset.status = status;
    if (status === this.status) return;
    this.status = status;
    this.deps.bus.emit('player:status', { status, slot: this.current });
  }

  /** Where the playing video should be right now (seconds). */
  private livePosition(slot: LiveSlot): number {
    const elapsed = (this.deps.now() - slot.episodeStart) / 1000;
    return slot.replaced ? slot.playFrom + (elapsed - slot.offset) : elapsed;
  }

  private sync(force: boolean): void {
    const { store, failed } = this.deps;
    const id = store.get().channelId;
    const channel = id ? this.deps.channel(id) : undefined;
    const slot = channel ? resolveSlot(channel, this.deps.programs(), this.deps.now(), failed.asSet()) : null;
    this.current = slot;

    // Announce program/episode changes (the UI updates titles, progress, guide highlight).
    const slotKey = slot ? `${slot.channel.id}|${slot.airing.start}|${slot.episodeStart}|${slot.episode.id}` : '';
    if (slotKey !== this.lastSlotKey || force) {
      this.lastSlotKey = slotKey;
      this.deps.bus.emit('slot:changed', { slot });
    }

    if (!this.powered) return;
    if (!this.player) {
      this.setStatus(store.get().consented ? 'tuning' : 'consent');
      return;
    }
    if (this.holds.size) {
      this.setStatus('standby');
      return;
    }
    if (!slot) {
      this.setStatus('error');
      return;
    }
    if (!this.ready || document.hidden) return;
    if (this.status === 'config-error') return;

    const key = `${slot.channel.id}|${slot.episode.id}|${slot.episodeStart}`;
    if (key === this.endedKey) {
      this.setStatus('intermission');
      return;
    }
    if (key !== this.loadedKey) {
      if (!this.visible) {
        // Not allowed to start playback off-screen: wait until the player is visible again.
        this.setStatus('tuning');
        return;
      }
      this.load(slot, key);
      return;
    }
    this.watch(slot);
  }

  private load(slot: LiveSlot, key: string): void {
    const p = this.player!;
    this.loadedKey = key;
    this.endedKey = '';
    this.loadedAt = this.deps.now();
    this.retried = false;
    this.playingConfirmed = false;
    this.setStatus('tuning');
    try {
      if (slot.episode.live) {
        p.loadVideoById({ videoId: slot.episode.id });
      } else {
        const start = Math.max(0, this.livePosition(slot));
        const remaining = (slot.episodeEnd - this.deps.now()) / 1000;
        p.loadVideoById({
          videoId: slot.episode.id,
          startSeconds: Math.floor(start),
          // Stop exactly at the end of the slot so YouTube's end screen never shows.
          endSeconds: Math.ceil(start + remaining),
        });
      }
      this.applyAudio();
    } catch (err) {
      console.warn('[player] load failed', err);
    }
  }

  /** Drift correction, stall detection and intermissions for the episode already loaded. */
  private watch(slot: LiveSlot): void {
    const p = this.player!;
    let state: number;
    try {
      state = p.getPlayerState();
    } catch {
      return;
    }
    const sinceLoad = (this.deps.now() - this.loadedAt) / 1000;

    if (!this.playingConfirmed && state !== PlayerState.PAUSED) {
      if (state === PlayerState.PLAYING) {
        this.playingConfirmed = true;
      } else if (sinceLoad > STALL_SKIP) {
        this.skip(slot.episode.id, -1, false);
        return;
      } else if (sinceLoad > STALL_RETRY && !this.retried) {
        this.retried = true;
        this.loadedKey = '';
        this.sync(false);
        return;
      }
    }

    if (state === PlayerState.PAUSED) {
      if (this.status !== 'paused') this.setStatus('paused');
      return;
    }
    if (slot.episode.live) return;

    if (state === PlayerState.ENDED) {
      if (this.deps.now() < slot.episodeEnd - 1500) this.intermission();
      return;
    }

    if (state === PlayerState.PLAYING && this.ticks % 5 === 0) {
      const expected = this.livePosition(slot);
      let duration = 0;
      try {
        duration = p.getDuration();
      } catch {}
      if (duration > 0 && expected >= duration - 1) return; // about to end; ENDED handles the gap
      if (Math.abs(this.currentTime() - expected) > DRIFT_TOLERANCE) {
        try {
          p.seekTo(expected, true);
        } catch {}
      }
    }
  }

  /** The video ended before its slot (shorter than announced): stop it and show our own "up next" screen. */
  private intermission(): void {
    this.endedKey = this.loadedKey;
    try {
      this.player?.stopVideo();
    } catch {}
    this.setStatus('intermission');
  }

  private skip(videoId: string, code: number, persistent: boolean): void {
    this.deps.failed.add(videoId, persistent);
    this.deps.bus.emit('player:skipped', { videoId, code });
    this.loadedKey = '';
    // The scheduler now picks a deterministic stand-in for the same slot.
    setTimeout(() => this.sync(true), 250);
  }

  private onState(state: number): void {
    if (!this.powered || this.holds.size) return;
    const slot = this.current;
    if (state === PlayerState.PLAYING) {
      this.playingConfirmed = true;
      this.setStatus('playing');
      if (slot && !slot.episode.live) {
        const expected = this.livePosition(slot);
        if (Math.abs(this.currentTime() - expected) > 3) {
          try {
            this.player?.seekTo(expected, true);
          } catch {}
        }
        let duration = 0;
        try {
          duration = this.player?.getDuration() ?? 0;
        } catch {}
        if (duration > 0) this.deps.bus.emit('player:duration', { videoId: slot.episode.id, duration: Math.floor(duration) });
      }
      this.applyAudio();
    } else if (state === PlayerState.PAUSED) {
      this.setStatus('paused');
    } else if (state === PlayerState.ENDED) {
      if (slot && this.deps.now() < slot.episodeEnd - 1500) this.intermission();
    } else if (state === PlayerState.BUFFERING && this.status !== 'playing' && this.status !== 'paused') {
      this.setStatus('tuning');
    }
  }

  private onError(code: number): void {
    const slot = this.current;
    if (code === 153) {
      // The embed did not receive a Referer: a site configuration problem, not a broken video.
      this.setStatus('config-error');
      return;
    }
    if (!slot) return;
    const id = slot.episode.id;
    if (code === 5 && !this.retriedError.has(id)) {
      // HTML5 player error: retry once at the live position.
      this.retriedError.add(id);
      this.loadedKey = '';
      setTimeout(() => this.sync(true), 800);
      return;
    }
    this.skip(id, code, code === 100 || code === 101 || code === 150 || code === 2);
  }

  private applyAudio(): void {
    const p = this.player;
    if (!p || !this.ready) return;
    const s = this.deps.store.get();
    try {
      // Sound only after a user gesture (browser autoplay policy).
      if (s.muted || !s.hadGesture) p.mute();
      else p.unMute();
      p.setVolume(s.volume);
    } catch {}
  }

  private applyCaptions(on: boolean): void {
    const p = this.player;
    if (!p || !this.ready) return;
    try {
      if (on) {
        p.loadModule('captions');
        p.setOption('captions', 'track', { languageCode: this.deps.store.get().lang === 'pt' ? 'pt' : 'en' });
      } else {
        p.unloadModule('captions');
      }
    } catch {}
  }
}
