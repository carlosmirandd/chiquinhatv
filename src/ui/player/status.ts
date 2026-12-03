/**
 * Single source of truth for the player status as the page shows it: `#screen[data-status]` plus the
 * `has-player` class the engine adds once the YouTube player exists. Watching the attribute (not only the
 * `player:status` event) also catches statuses set directly on the element, e.g. by main.ts when the
 * YouTube API fails to load.
 */
import type { PlayerStatus } from '../../state/events';
import { parseStatus } from './state';

export interface StatusSource {
  get(): PlayerStatus;
  /** The YouTube player has been created (the iframe exists and is controlled by the engine). */
  hasPlayer(): boolean;
  /** Called whenever the status or `hasPlayer` changes. */
  subscribe(listener: () => void): () => void;
  /** Re-read the element now (e.g. from a `player:status` event, before the MutationObserver fires). */
  sync(): void;
}

export function watchStatus(screen: HTMLElement): StatusSource {
  const listeners = new Set<() => void>();
  let status = parseStatus(screen.dataset.status);
  let hasPlayer = screen.classList.contains('has-player');

  const sync = (): void => {
    const nextStatus = parseStatus(screen.dataset.status);
    const nextHasPlayer = screen.classList.contains('has-player');
    if (nextStatus === status && nextHasPlayer === hasPlayer) return;
    status = nextStatus;
    hasPlayer = nextHasPlayer;
    for (const l of [...listeners]) l();
  };

  new MutationObserver(sync).observe(screen, { attributes: true, attributeFilter: ['data-status', 'class'] });

  return {
    get: () => status,
    hasPlayer: () => hasPlayer,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sync,
  };
}
