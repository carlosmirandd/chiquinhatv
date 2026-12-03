/**
 * Typed event bus for things that are not state (moments in time).
 */
import type { Grade, LiveSlot } from '../types';

export type PlayerStatus = 'idle' | 'tuning' | 'playing' | 'intermission' | 'error' | 'off';

export interface AppEvents {
  /** The merged grade changed (loaded, or a user channel was added/removed). */
  'grade:changed': { grade: Grade };
  /** The live slot of the tuned channel changed (new channel, new episode, new airing). */
  'slot:changed': { slot: LiveSlot | null };
  /** Fired every second (only while the page is visible). */
  tick: { now: number };
  'player:status': { status: PlayerStatus; slot: LiveSlot | null };
  /** A video could not be played and was skipped. */
  'player:skipped': { videoId: string; code: number };
  /** Ask the UI to show a toast. */
  toast: { message: string; icon?: 'check' | 'alert' | 'info' | 'bell' | 'link'; action?: { label: string; run: () => void } };
  /** Ask the guide to open the details of an airing. */
  'guide:open': { channelId: string; start: number };
  /** Ask the guide to scroll to the current time / focus the tuned channel. */
  'guide:focus-now': Record<string, never>;
  /** Open one of the app-level sheets. */
  'ui:open': { sheet: 'settings' | 'builder' | 'shortcuts' | 'about' | 'parental' | 'bedtime'; data?: unknown };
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
