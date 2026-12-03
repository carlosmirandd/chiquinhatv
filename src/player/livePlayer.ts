/**
 * The live engine: keeps one YouTube player in sync with the scheduler, like a TV tuned to a channel.
 *
 * - Every tick it asks the scheduler what is on air. A new episode → load it at the right second.
 * - Same episode → check drift every few seconds and seek if the player wandered (buffering, sleep, pause).
 * - "Only live": a pause is undone by jumping back to the live position.
 * - A video that fails (removed, embedding disabled) is remembered and the channel skips it at once.
 * - A video shorter than its metadata shows an intermission card until the next episode starts.
 */
import { resolveSlot, type Programs } from '../core/schedule';
import type { AppEvents, PlayerStatus } from '../state/events';
import type { EventBus } from '../state/events';
import type { AppState, Store } from '../state/store';
import type { Channel, LiveSlot } from '../types';
import type { FailedVideos } from './failed';
import { isEmbedError, loadYouTubeApi, PlayerState, YT_HOST, type YTPlayer } from './youtube';

export interface LivePlayerDeps {
  store: Store<AppState>;
  bus: EventBus<AppEvents>;
  failed: FailedVideos;
  channel(id: string): Channel | undefined;
  programs(): Programs;
  now(): number;
}

/** Seconds of drift tolerated before seeking. */
const DRIFT_TOLERANCE = 6;
/** Seconds without reaching PLAYING before the load is retried, then skipped. */
const STALL_RETRY = 15;
const STALL_SKIP = 35;

export class LivePlayer {
  private player: YTPlayer | null = null;
  private ready = false;
  private loadedKey = '';
  private loadedAt = 0;
  private retried = false;
  private playingConfirmed = false;
  private ownPause = false;
  private powered = true;
  private ticks = 0;
  private current: LiveSlot | null = null;
  private status: PlayerStatus = 'idle';
  private mount: HTMLElement;

  constructor(
    private readonly host: HTMLElement,
    private readonly deps: LivePlayerDeps,
  ) {
    this.mount = document.createElement('div');
    this.mount.className = 'screen__iframe';
    host.append(this.mount);

    const { store } = deps;
    store.select((s) => s.muted, () => this.applyAudio());
    store.select((s) => s.volume, () => this.applyAudio());
    store.select((s) => s.hadGesture, () => this.applyAudio());
    store.select((s) => s.captions, (on) => this.applyCaptions(on));
    store.select((s) => s.channelId, () => this.sync(true));
  }

  async init(): Promise<void> {
    const YT = await loadYouTubeApi();
    const s = this.deps.store.get();
    await new Promise<void>((resolve) => {
      this.player = new YT.Player(this.mount, {
        width: '100%',
        height: '100%',
        host: YT_HOST,
        playerVars: {
          autoplay: 1,
          controls: 0,
          disablekb: 1,
          fs: 0,
          rel: 0,
          playsinline: 1,
          iv_load_policy: 3,
          cc_load_policy: s.captions ? 1 : 0,
          cc_lang_pref: s.lang,
          hl: s.lang === 'pt' ? 'pt-BR' : 'en',
          enablejsapi: 1,
          origin: location.origin,
          widget_referrer: location.href,
        },
        events: {
          onReady: () => {
            this.ready = true;
            this.player?.mute();
            resolve();
          },
          onStateChange: (e) => this.onState(e.data),
          onError: (e) => this.onError(e.data),
          onAutoplayBlocked: () => {
            // Browsers allow muted autoplay: fall back to muted.
            this.deps.store.set({ muted: true });
            this.player?.mute();
            this.player?.playVideo();
          },
        },
      });
    });
    this.sync(true);
  }

  /** The slot currently on screen. */
  get slot(): LiveSlot | null {
    return this.current;
  }

  get playerStatus(): PlayerStatus {
    return this.status;
  }

  /** Called once per second by the app clock. */
  tick(): void {
    this.ticks++;
    this.sync(false);
  }

  /** Re-evaluate now (after a grade change, a failure, or returning to the tab). */
  refresh(): void {
    this.sync(true);
  }

  /** Bedtime: the TV goes dark. */
  powerOff(): void {
    if (!this.powered) return;
    this.powered = false;
    this.loadedKey = '';
    try {
      this.player?.stopVideo();
    } catch {}
    this.setStatus('off');
  }

  powerOn(): void {
    if (this.powered) return;
    this.powered = true;
    this.sync(true);
  }

  get isPoweredOn(): boolean {
    return this.powered;
  }

  /** Seconds into the current episode according to the player (for progress UI). */
  currentTime(): number {
    try {
      return this.player?.getCurrentTime() ?? 0;
    } catch {
      return 0;
    }
  }

  /** The iframe, for fullscreen and focus handling. */
  get iframe(): HTMLIFrameElement | null {
    try {
      return this.player?.getIframe() ?? null;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------------

  private setStatus(status: PlayerStatus): void {
    this.host.dataset.status = status;
    if (status === this.status) return;
    this.status = status;
    this.deps.bus.emit('player:status', { status, slot: this.current });
  }

  private sync(force: boolean): void {
    if (!this.powered) return;
    const { store, failed } = this.deps;
    const id = store.get().channelId;
    const channel = id ? this.deps.channel(id) : undefined;
    if (!channel) {
      this.current = null;
      this.deps.bus.emit('slot:changed', { slot: null });
      return;
    }
    const now = this.deps.now();
    const slot = resolveSlot(channel, this.deps.programs(), now, failed.asSet());
    const key = slot ? `${channel.id}|${slot.episode.id}|${slot.episodeStart}` : `${channel.id}|none`;
    const changed = key !== this.loadedKey;

    if (changed || force) {
      const prevKey = this.current ? `${this.current.channel.id}|${this.current.airing.start}|${this.current.episode.id}` : '';
      this.current = slot;
      const nextKey = slot ? `${slot.channel.id}|${slot.airing.start}|${slot.episode.id}` : '';
      if (prevKey !== nextKey || force) this.deps.bus.emit('slot:changed', { slot });
    } else {
      this.current = slot;
    }

    if (!slot) {
      this.setStatus('error');
      return;
    }
    if (!this.ready || !this.player) {
      this.setStatus('tuning');
      return;
    }

    if (changed) {
      this.load(slot, key, now);
      return;
    }
    this.watch(slot, now);
  }

  private load(slot: LiveSlot, key: string, now: number): void {
    const p = this.player!;
    this.loadedKey = key;
    this.loadedAt = now;
    this.retried = false;
    this.playingConfirmed = false;
    this.setStatus('tuning');
    const startSeconds = slot.episode.live ? undefined : Math.max(0, Math.floor((now - slot.episodeStart) / 1000));
    try {
      p.loadVideoById({ videoId: slot.episode.id, startSeconds: startSeconds && startSeconds > 1 ? startSeconds : 0 });
      this.applyAudio();
    } catch (err) {
      console.warn('[player] load failed', err);
    }
  }

  /** Drift correction, stall detection and intermissions for the episode already loaded. */
  private watch(slot: LiveSlot, now: number): void {
    const p = this.player!;
    let state: number;
    try {
      state = p.getPlayerState();
    } catch {
      return;
    }
    const sinceLoad = (now - this.loadedAt) / 1000;

    if (!this.playingConfirmed) {
      if (state === PlayerState.PLAYING) {
        this.playingConfirmed = true;
      } else if (sinceLoad > STALL_SKIP) {
        // Never started: treat as broken for this session and move on.
        this.deps.failed.add(slot.episode.id, false);
        this.deps.bus.emit('player:skipped', { videoId: slot.episode.id, code: -1 });
        this.loadedKey = '';
        this.sync(true);
        return;
      } else if (sinceLoad > STALL_RETRY && !this.retried) {
        this.retried = true;
        this.loadedKey = '';
        this.sync(false);
        return;
      }
    }

    if (slot.episode.live) return;
    const expected = (now - slot.episodeStart) / 1000;

    let duration = 0;
    try {
      duration = p.getDuration();
    } catch {}
    // The real video is shorter than the schedule thinks: wait for the next episode.
    if (state === PlayerState.ENDED || (duration > 0 && expected > duration - 0.5)) {
      if (now < slot.episodeEnd - 500) this.setStatus('intermission');
      return;
    }

    if (state === PlayerState.PAUSED && !this.ownPause) {
      // Only live: resume at the live position.
      try {
        p.seekTo(expected, true);
        p.playVideo();
      } catch {}
      return;
    }

    if (state === PlayerState.PLAYING && this.ticks % 4 === 0) {
      const actual = this.currentTime();
      if (Math.abs(actual - expected) > DRIFT_TOLERANCE) {
        try {
          p.seekTo(expected, true);
        } catch {}
      }
    }
  }

  private onState(state: number): void {
    if (!this.powered) return;
    if (state === PlayerState.PLAYING) {
      this.playingConfirmed = true;
      this.setStatus('playing');
      const slot = this.current;
      // loadVideoById rounds startSeconds and buffering takes time: fine-tune once playing.
      if (slot && !slot.episode.live) {
        const expected = (this.deps.now() - slot.episodeStart) / 1000;
        if (Math.abs(this.currentTime() - expected) > 3) {
          try {
            this.player?.seekTo(expected, true);
          } catch {}
        }
      }
      this.applyAudio();
    } else if (state === PlayerState.ENDED) {
      const slot = this.current;
      if (slot && this.deps.now() < slot.episodeEnd - 500) this.setStatus('intermission');
    } else if (state === PlayerState.BUFFERING && this.status !== 'playing') {
      this.setStatus('tuning');
    }
  }

  private onError(code: number): void {
    const slot = this.current;
    if (!slot) return;
    this.deps.failed.add(slot.episode.id, isEmbedError(code));
    this.deps.bus.emit('player:skipped', { videoId: slot.episode.id, code });
    this.loadedKey = '';
    // The pool changed, so the scheduler gives another episode for the same instant.
    setTimeout(() => this.sync(true), 300);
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
