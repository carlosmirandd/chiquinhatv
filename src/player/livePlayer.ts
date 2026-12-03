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
import { normalizeLanguages, normalizeTracks, pickCaption, trackOption, trackOptions } from './captions';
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
/**
 * Seconds without reaching PLAYING before the load is retried, then the video is skipped. Counted from the first
 * load of the episode (the retry does not restart it) on the monotonic clock, so a clock correction is not a stall.
 */
const STALL_RETRY = 15;
const STALL_SKIP = 35;
/**
 * Seconds a load may stay UNSTARTED (or CUED) before it counts as a refused autoplay: some browsers refuse it without
 * YouTube sending onAutoplayBlocked. Shorter than STALL_RETRY, so such a load is never reloaded in a loop.
 */
const AUTOPLAY_WAIT = 8;
/** Milliseconds to wait for the embed's onReady before showing the error screen (embed host blocked). */
const READY_TIMEOUT = 20_000;

/** bedtime / sleep timer / daily screen-time limit / kids "tap to continue" between programs / manual. */
export type PowerReason = 'bedtime' | 'sleep' | 'limit' | 'hold' | 'manual';

export class LivePlayer {
  private player: YTPlayer | null = null;
  private ready = false;
  /** The YouTube API or the embed could not be loaded: the error screen stays until the embed gets ready. */
  private initFailed = false;
  private loadedKey = '';
  /** Video id passed to the last loadVideoById (empty while nothing of ours is loading). */
  private loadedId = '';
  /** Episode that ended before its slot: the player is stopped and our own "up next" screen is shown. */
  private endedKey = '';
  /** performance.now() of the episode's first load (kept by the stall retry). */
  private loadedAt = 0;
  /** performance.now() since which the load has been seen UNSTARTED/CUED without a break (0: not seen). */
  private unstartedSince = 0;
  private retried = false;
  /** Bumped for every YouTube player created: events and timers of a replaced player are ignored. */
  private generation = 0;
  /** Captions preference the current player was created with (cc_load_policy is fixed at creation). */
  private builtCaptions: boolean | null = null;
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
    store.select(
      (s) => s.muted,
      () => this.applyAudio(),
    );
    store.select(
      (s) => s.volume,
      () => this.applyAudio(),
    );
    store.select(
      (s) => s.hadGesture,
      () => this.applyAudio(),
    );
    store.select(
      (s) => s.captions,
      (on) => this.onCaptionsPref(on),
    );
    store.select(
      (s) => `${s.captionLang}|${s.captionTranslateTo}`,
      () => this.syncCaptions(),
    );
    store.select(
      (s) => s.channelId,
      () => {
        this.retriedError.clear();
        this.sync(true);
      },
    );

    // Autoplay only while at least half of the player is on screen (below the sticky header).
    this.observeVisibility();

    // No background play: stop when the page is hidden, re-tune live when it comes back.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.stop();
      else this.sync(true);
    });
  }

  /**
   * Create the YouTube player. Call only after the viewer consented (privacy policy + YouTube Terms).
   * Rejects when the IFrame API cannot load or the embed never gets ready; the engine then stays on the error
   * screen (whose Retry reloads the page), and still comes back by itself if the embed gets ready later.
   */
  async init(): Promise<void> {
    if (this.player) return;
    try {
      await this.create();
    } catch (err) {
      this.initFailed = true;
      this.sync(true);
      throw err;
    }
    this.sync(true);
  }

  private async create(): Promise<void> {
    const gen = ++this.generation;
    const current = () => gen === this.generation;
    const YT = await loadYouTubeApi();
    const s = this.deps.store.get();
    this.builtCaptions = s.captions;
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
      hl: s.lang === 'pt' ? 'pt-BR' : 'en',
    });
    // cc_lang_pref only with captions on: on its own it makes YouTube show that language's captions anyway.
    if (s.captions) params.set('cc_lang_pref', s.lang);
    const iframe = document.createElement('iframe');
    iframe.id = 'yt-player';
    const first = this.current && !this.current.unplayable ? this.current.episode.id : '';
    iframe.src = `${YT_HOST}/embed/${first}?${params}`;
    iframe.title = 'YouTube';
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    // Keep remote-control keys with the app: the iframe is not in the Tab order.
    iframe.tabIndex = -1;
    this.mount.replaceChildren(iframe);

    await new Promise<void>((resolve, reject) => {
      // A player replaced meanwhile (see rebuild) settles quietly: only the current one may report a failure.
      const timer = setTimeout(
        () => (current() ? reject(new Error('YouTube player did not get ready')) : resolve()),
        READY_TIMEOUT,
      );
      this.player = new YT.Player(iframe, {
        events: {
          onReady: () => {
            if (!current()) return;
            clearTimeout(timer);
            this.ready = true;
            this.applyAudio();
            this.host.classList.add('has-player');
            if (this.initFailed) {
              // Ready after init() gave up (slow network): the player works after all.
              this.initFailed = false;
              this.sync(true);
            }
            // The captions preference changed while this player was getting ready.
            if (this.deps.store.get().captions !== this.builtCaptions)
              setTimeout(() => void this.rebuild(), 0);
            resolve();
          },
          onStateChange: (e) => current() && this.onState(e.data),
          onError: (e) => current() && this.onError(e.data),
          onAutoplayBlocked: () => current() && this.autoplayRefused(),
          onApiChange: () => current() && this.syncCaptions(),
        },
      });
    });
  }

  /**
   * Captions are set with the documented player parameters (cc_load_policy, cc_lang_pref), which only apply when the
   * player is created: a new preference re-creates the player, which then re-tunes live.
   */
  private onCaptionsPref(on: boolean): void {
    // Not ready yet: onReady compares the preference with the one the player was built with.
    if (this.player && this.ready && on !== this.builtCaptions) void this.rebuild();
  }

  /**
   * cc_load_policy=0 is not a promise: a video whose owner turned captions on by default, or a caption choice the
   * iframe remembers, still shows them. When the viewer turned captions off, the captions module is unloaded too
   * (best effort: the method is optional and any failure is ignored).
   */
  private appliedCaption = '';

  private syncCaptions(): void {
    const player = this.player;
    if (!player || !this.ready) return;
    const s = this.deps.store.get();
    if (!s.captions) {
      try {
        player.unloadModule?.('captions');
      } catch {}
      this.deps.bus.emit('player:captions', { info: null });
      return;
    }
    // With captions on, the viewer's track choice (and translation) goes through the captions module. If the player
    // does not offer it, the track YouTube picked from cc_lang_pref stays and the panel offers no choice.
    try {
      const tracks = normalizeTracks(player.getOption?.('captions', 'tracklist'));
      const languages = normalizeLanguages(player.getOption?.('captions', 'translationLanguages'));
      const choice = pickCaption(tracks, languages, s.captionLang, s.captionTranslateTo);
      if (choice && player.setOption) {
        const key = `${this.loadedId}|${choice.track.languageCode}|${choice.track.asr}|${choice.translateTo ?? ''}`;
        if (key !== this.appliedCaption) {
          player.setOption('captions', 'track', trackOption(choice));
          this.appliedCaption = key;
        }
      }
      this.deps.bus.emit('player:captions', {
        info: tracks.length
          ? {
              tracks: trackOptions(tracks).map((t) => ({ code: t.languageCode, name: t.name, asr: t.asr })),
              languages: languages.map((l) => ({ code: l.languageCode, name: l.name })),
              active: choice ? { code: choice.track.languageCode, translateTo: choice.translateTo } : null,
            }
          : null,
      });
    } catch {
      this.deps.bus.emit('player:captions', { info: null });
    }
  }

  /** Replace the YouTube player by a new one (same mount, current preferences) and re-tune live. */
  private async rebuild(): Promise<void> {
    const old = this.player;
    if (!old || !this.ready) return;
    this.ready = false;
    this.player = null;
    this.loadedKey = '';
    this.loadedId = '';
    this.host.classList.remove('has-player');
    try {
      old.destroy();
    } catch {}
    const created = this.create(); // bumps the generation now: the old player's events no longer count
    this.sync(true);
    try {
      await created;
    } catch (err) {
      console.warn('[player] the player could not be re-created', err);
      this.initFailed = true;
    }
    this.sync(true);
  }

  /**
   * The browser refused autoplay (onAutoplayBlocked): retry muted, and if even that is refused (e.g. iOS Low Power
   * Mode) offer "tap to watch". Only for a load of ours that is still waiting to start on screen: never restart a
   * video stopped meanwhile (a sheet, the TV off, a hidden tab), nor cover an error or an intermission.
   */
  private autoplayRefused(): void {
    if (!this.waitingToPlay()) return;
    this.deps.store.set({ muted: true });
    try {
      this.player?.mute();
      this.player?.playVideo();
    } catch {}
    const key = this.loadedKey;
    setTimeout(() => {
      const waiting = this.status === 'tuning' || this.status === 'paused';
      if (waiting && key === this.loadedKey && this.waitingToPlay()) this.setStatus('blocked');
    }, 1500);
  }

  /** A load of ours is waiting to start: TV on, nothing covering the player, tab shown, player on screen. */
  private waitingToPlay(): boolean {
    return (
      this.powered &&
      !this.holds.size &&
      !document.hidden &&
      this.visible &&
      !!this.loadedKey &&
      !this.playingConfirmed &&
      !this.isStale()
    );
  }

  /**
   * Visibility of the player for the "at least half on screen" rule, measured below the sticky, translucent app
   * header (it covers the top of the page): the observer's root is inset by the header's height, re-measured when
   * the header resizes.
   */
  private observeVisibility(): void {
    if (!('IntersectionObserver' in window)) return;
    const header = document.getElementById('app-header');
    let observer: IntersectionObserver | null = null;
    let inset = -1;
    const observe = (): void => {
      const height = Math.max(0, Math.round(header?.getBoundingClientRect().height ?? 0));
      if (height === inset) return;
      inset = height;
      observer?.disconnect();
      observer = new IntersectionObserver((entries) => this.onVisibility(entries), {
        rootMargin: `${-height}px 0px 0px 0px`,
        threshold: [0, 0.5, 1],
      });
      observer.observe(this.host);
    };
    observe();
    if (header && 'ResizeObserver' in window) new ResizeObserver(observe).observe(header);
  }

  private onVisibility(entries: readonly { intersectionRatio: number }[]): void {
    const e = entries[entries.length - 1];
    if (!e) return;
    const wasVisible = this.visible;
    this.visible = e.intersectionRatio >= 0.5;
    if (this.visible && !wasVisible) {
      // Back on screen: a load still waiting to start gets a fresh wait (time spent off-screen is not a stall).
      if (!this.playingConfirmed) this.restartWait();
      this.sync(true);
    }
  }

  private restartWait(): void {
    this.loadedAt = performance.now();
    this.unstartedSince = 0;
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

  /** The player's iframe, or null while there is no usable player (not created, or the embed never got ready). */
  get iframe(): HTMLIFrameElement | null {
    if (this.initFailed) return null;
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
    if (!this.loadedKey || slot.unplayable) {
      // Nothing of ours is loaded (stopped off-screen, skipped, or nothing on this slot can play): never resume
      // whatever the iframe still holds. Tune the slot instead; sync loads it, within this gesture, when allowed.
      this.sync(true);
      return;
    }
    if (!this.playingConfirmed) {
      // "Tap to watch" after autoplay was refused: the wait for PLAYING starts now, not at the load.
      this.restartWait();
      this.retried = false;
    }
    try {
      if (this.deps.store.get().hadGesture && !this.deps.store.get().muted) p.unMute();
      if (slot.episode.live) p.playVideo();
      else {
        p.seekTo(this.livePosition(slot), true);
        p.playVideo();
      }
    } catch {}
  }

  /**
   * The viewer's Pause (remote/keyboard Pause key, the Pause button beside the player): pausing is never blocked.
   * The status turns 'paused' when the iframe confirms it; goLive() ("Voltar ao vivo") rejoins the schedule live.
   * Returns false when nothing of ours is playing or tuning in (TV off, a sheet over the player, no player yet).
   */
  pause(): boolean {
    const p = this.player;
    if (!p || !this.ready || !this.powered || this.holds.size || !this.loadedKey) return false;
    if (this.status !== 'playing' && this.status !== 'tuning') return false;
    try {
      p.pauseVideo();
    } catch {
      return false;
    }
    return true;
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

  /**
   * Stop the video. `endedKey` is kept on purpose: an episode that already ended keeps its "up next" screen after a
   * sheet, a hidden tab or a power cycle instead of being loaded again past its real end. load() clears it.
   */
  private stop(): void {
    this.loadedKey = '';
    this.loadedId = '';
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
    const { store } = this.deps;
    const failed = this.deps.failed.asSet();
    const id = store.get().channelId;
    const channel = id ? this.deps.channel(id) : undefined;
    const slot = channel ? resolveSlot(channel, this.deps.programs(), this.deps.now(), failed) : null;
    this.current = slot;

    // Announce program/episode changes (the UI updates titles, progress, guide highlight).
    const slotKey = slot
      ? `${slot.channel.id}|${slot.airing.start}|${slot.episodeStart}|${slot.episode.id}`
      : '';
    if (slotKey !== this.lastSlotKey || force) {
      this.lastSlotKey = slotKey;
      this.deps.bus.emit('slot:changed', { slot });
    }

    if (!this.powered) return;
    if (this.initFailed) {
      // The YouTube API or the embed did not load: keep the error screen (its Retry reloads the page).
      this.setStatus('error');
      return;
    }
    if (!this.player) {
      this.setStatus(store.get().consented ? 'tuning' : 'consent');
      return;
    }
    if (this.holds.size) {
      this.setStatus('standby');
      return;
    }
    if (!slot || slot.unplayable || failed.has(slot.episode.id)) {
      // Nothing tuned, or every video that could fill this slot failed on this device. Never leave the old video
      // playing under the "no signal" screen, and never load a video known to be broken (that would load, fail and
      // skip in a loop). Each tick looks again, so it plays as soon as the schedule moves on or the failed list changes.
      if (this.loadedKey) this.stop();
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
        // Not allowed to start playback off-screen: stop what was playing (another channel or episode) and wait
        // until the player is visible again.
        if (this.loadedKey) this.stop();
        this.setStatus('tuning');
        return;
      }
      this.load(slot, key);
      return;
    }
    this.watch(slot);
  }

  /** Load the slot's episode at the live position. `retry`: the same episode again after a stall. */
  private load(slot: LiveSlot, key: string, retry = false): void {
    const p = this.player!;
    this.loadedKey = key;
    this.loadedId = slot.episode.id;
    this.endedKey = '';
    if (!retry) {
      this.loadedAt = performance.now();
      this.retried = false;
    } else {
      this.retried = true;
    }
    this.unstartedSince = 0;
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
    if (!this.playingConfirmed) {
      if (state === PlayerState.PLAYING) {
        this.playingConfirmed = true;
      } else if (state !== PlayerState.PAUSED && this.status !== 'blocked' && this.visible) {
        // Not while 'blocked' (waiting for the viewer's tap after autoplay was refused is not a stall), nor while
        // the player is off-screen (playback may not start there; the wait restarts when it is back).
        const t = performance.now();
        if (state === PlayerState.UNSTARTED || state === PlayerState.CUED) {
          // Never started, and YouTube said nothing: some browsers refuse autoplay without onAutoplayBlocked.
          // Offer "tap to watch" instead of reloading (it would stay unstarted again) or skipping a good video.
          if (!this.unstartedSince) this.unstartedSince = t;
          else if (t - this.unstartedSince > AUTOPLAY_WAIT * 1000) {
            this.setStatus('blocked');
            return;
          }
        } else {
          this.unstartedSince = 0;
        }
        const sinceLoad = (t - this.loadedAt) / 1000;
        if (sinceLoad > STALL_SKIP) {
          this.skip(slot.episode.id, -1, false);
          return;
        }
        if (sinceLoad > STALL_RETRY && !this.retried) {
          this.load(slot, this.loadedKey, true);
          return;
        }
      }
    }

    if (state === PlayerState.PAUSED) {
      if (this.status !== 'paused' && !this.awaitingTap()) this.setStatus('paused');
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

  /**
   * "Tap to watch" is up and the video never played: a PAUSED state then is the refused autoplay itself (the viewer
   * cannot reach the hidden player), so it must not swap the tap card for a "paused" video that never started.
   */
  private awaitingTap(): boolean {
    return this.status === 'blocked' && !this.playingConfirmed;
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
    this.loadedId = '';
    // The scheduler now picks a deterministic stand-in for the same slot (or marks it unplayable).
    setTimeout(() => this.sync(true), 250);
  }

  /** The video the iframe says it holds ('' when unknown). */
  private reportedId(): string {
    try {
      return this.player?.getVideoData?.()?.video_id ?? '';
    } catch {
      return '';
    }
  }

  /**
   * Iframe events arrive by postMessage, after any loadVideoById we made meanwhile: an event left over from the
   * previous video (after a zap or an episode change) must not be credited to the one we just loaded.
   */
  private isStale(): boolean {
    if (!this.loadedId) return false;
    const reported = this.reportedId();
    return reported !== '' && reported !== this.loadedId;
  }

  private onState(state: number): void {
    if (!this.powered || this.holds.size) return;
    if (this.isStale()) return;
    const slot = this.current;
    if (state === PlayerState.PLAYING) {
      this.playingConfirmed = true;
      this.setStatus('playing');
      this.syncCaptions();
      // The track list can arrive a moment after playback starts.
      setTimeout(() => this.syncCaptions(), 2000);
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
        // Only a duration the iframe positively attributes to our video (it rewrites user channels' schedules).
        const id = slot.episode.id;
        if (duration > 0 && id === this.loadedId && this.reportedId() === id) {
          this.deps.bus.emit('player:duration', { videoId: id, duration: Math.floor(duration) });
        }
      }
      this.applyAudio();
    } else if (state === PlayerState.PAUSED) {
      if (!this.awaitingTap()) this.setStatus('paused');
    } else if (state === PlayerState.ENDED) {
      if (slot && this.deps.now() < slot.episodeEnd - 1500) this.intermission();
    } else if (state === PlayerState.BUFFERING && this.status !== 'playing' && this.status !== 'paused') {
      this.setStatus('tuning');
    }
  }

  private onError(code: number): void {
    if (code === 153) {
      // The embed did not receive a Referer: a site configuration problem, not a broken video.
      this.setStatus('config-error');
      return;
    }
    // The error belongs to the video we loaded; ignore it when nothing of ours is loading (stopped, already
    // skipped) or when the iframe still reports the previous video.
    const id = this.loadedId;
    if (!id || this.isStale()) return;
    if (code === 5 && !this.retriedError.has(id)) {
      // HTML5 player error: retry once at the live position.
      this.retriedError.add(id);
      this.loadedKey = '';
      this.loadedId = '';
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
}
