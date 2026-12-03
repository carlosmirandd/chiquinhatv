/**
 * Typed event bus for things that are not state (moments in time).
 */
import type { Grade, LiveSlot } from '../types';

/**
 * idle: nothing tuned yet · consent: waiting for the first-run consent (player not created) ·
 * tuning: loading · playing · paused: the viewer paused inside the player (show "back to live") ·
 * blocked: the browser blocked autoplay (show "tap to watch") · intermission: the video ended before its slot
 * (the player is stopped; an own "up next" screen is shown until the next episode) ·
 * error: nothing playable · config-error: the embed refused the client (e.g. YouTube error 153) ·
 * off: the TV is off (bedtime, sleep timer, screen-time limit) ·
 * standby: a modal sheet covers the player area, so the video is stopped and hidden (nothing may be drawn over it);
 * it re-tunes live when the sheet closes.
 */
export type PlayerStatus =
  | 'idle'
  | 'consent'
  | 'tuning'
  | 'playing'
  | 'paused'
  | 'blocked'
  | 'intermission'
  | 'error'
  | 'config-error'
  | 'off'
  | 'standby';

export interface AppEvents {
  /** The merged grade changed (loaded, or a user channel was added/removed). */
  'grade:changed': { grade: Grade };
  /** The live slot of the tuned channel changed (new channel, new episode, new airing). */
  'slot:changed': { slot: LiveSlot | null };
  /** Fired every second (only while the page is visible). */
  tick: { now: number };
  'player:status': { status: PlayerStatus; slot: LiveSlot | null };
  /** The real duration of a video, measured by the player (used to heal user channels without an API key). */
  'player:duration': { videoId: string; duration: number };
  /** Why the TV is off: shown by the off screen. */
  'player:power': { on: boolean; reason?: 'bedtime' | 'sleep' | 'limit' | 'hold' | 'manual' };
  /** Caption tracks of the playing video and the one shown (info null: captions off or none to choose from). */
  'player:captions': {
    info: {
      tracks: { code: string; name: string; asr: boolean }[];
      languages: { code: string; name: string }[];
      active: { code: string; translateTo: string | null } | null;
    } | null;
  };
  /** A video could not be played and was skipped. */
  'player:skipped': { videoId: string; code: number };
  /** Ask the UI to show a toast. */
  toast: {
    message: string;
    icon?: 'check' | 'alert' | 'info' | 'bell' | 'link';
    action?: { label: string; run: () => void };
  };
  /** Ask the guide to open the details of an airing. */
  'guide:open': { channelId: string; start: number };
  /** Ask the guide to scroll to the current time / focus the tuned channel. */
  'guide:focus-now': Record<string, never>;
  /** Open one of the app-level sheets. */
  'ui:open': {
    sheet:
      | 'settings'
      | 'builder'
      | 'shortcuts'
      | 'about'
      | 'privacy'
      | 'parental'
      | 'kids-settings'
      | 'sleep'
      | 'recent';
    data?: unknown;
  };
  /** Show the channel info banner (on zap, on the Info key). Rendered outside the player. */
  'osd:info': { reason: 'zap' | 'info' };
  /** The PWA can be installed (beforeinstallprompt); `install()` shows the browser prompt. */
  'pwa:installable': { install: () => Promise<void> | void } | null;
  /** The channel number typed with the remote/keyboard (live preview while typing). */
  'remote:digits': { digits: string };
}

type Handler<T> = (payload: T) => void;

export class EventBus<E extends object> {
  private handlers = new Map<keyof E, Set<Handler<never>>>();

  on<K extends keyof E>(type: K, handler: Handler<E[K]>): () => void {
    let set = this.handlers.get(type);
    if (!set) this.handlers.set(type, (set = new Set()));
    set.add(handler as Handler<never>);
    return () => set.delete(handler as Handler<never>);
  }

  emit<K extends keyof E>(type: K, payload: E[K]): void {
    const set = this.handlers.get(type);
    if (!set) return;
    for (const h of [...set]) {
      try {
        (h as Handler<E[K]>)(payload);
      } catch (err) {
        console.error(`[events] handler for "${String(type)}" failed`, err);
      }
    }
  }
}
