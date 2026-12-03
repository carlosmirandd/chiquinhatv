/**
 * Small DOM helpers shared by the guide views.
 */
import type { Episode } from '../../types';
import { h, prefersReducedMotion } from '../dom';
import { thumbUrl } from './model';

/** Element ids of the guide (one guide per page). */
export const IDS = {
  title: 'guide-title',
  body: 'guide-body',
  gridHelp: 'guide-grid-help',
  rowHint: 'guide-row-hint',
  dayTab: (offset: number) => `guide-day-${offset}`,
} as const;

/**
 * Rebuild part of the UI without losing keyboard focus: interactive elements carry a stable `data-fid`,
 * and the element with the same id gets the focus back after the rebuild.
 */
export function keepFocus(container: HTMLElement, rebuild: () => void): void {
  const active = document.activeElement;
  const fid = active instanceof HTMLElement && container.contains(active) ? active.dataset.fid : undefined;
  rebuild();
  if (fid) focusFid(container, fid);
}

export function focusFid(container: ParentNode, fid: string): boolean {
  const el = container.querySelector<HTMLElement>(`[data-fid="${CSS.escape(fid)}"]`);
  if (!el) return false;
  el.focus({ preventScroll: true });
  return true;
}

/** Height covered by the sticky app header. */
export function headerOffset(): number {
  return document.getElementById('app-header')?.offsetHeight ?? 0;
}

/** Height of the player that sticks under the header on phones (`--player-sticky-h`, 0 otherwise). */
export function stickyPlayerOffset(): number {
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--player-sticky-h'));
  return Number.isFinite(value) ? value : 0;
}

/** Top of the page area that is not covered by sticky elements (header + sticky phone player). */
function coveredTop(): number {
  return headerOffset() + stickyPlayerOffset();
}

function scrollBehavior(smooth: boolean): ScrollBehavior {
  return smooth && !prefersReducedMotion() ? 'smooth' : 'auto';
}

/** Scroll the page (not inner scrollers) so `el` is fully visible below the sticky header (and sticky player). */
export function revealOnPage(el: Element | null | undefined, smooth = false): void {
  if (!el) return;
  const r = el.getBoundingClientRect();
  const top = coveredTop() + 8;
  const bottom = window.innerHeight - 8;
  if (r.top < top) window.scrollBy({ top: r.top - top, behavior: scrollBehavior(smooth) });
  else if (r.bottom > bottom) window.scrollBy({ top: Math.min(r.bottom - bottom, r.top - top), behavior: scrollBehavior(smooth) });
}

/**
 * Scroll the page so `el` starts right below the sticky header — and below the sticky phone player, unless `el`
 * is the player itself (`belowPlayer: false`).
 */
export function scrollPageTo(el: Element, smooth = true, belowPlayer = true): void {
  const covered = belowPlayer ? coveredTop() : headerOffset();
  const top = el.getBoundingClientRect().top + window.scrollY - covered - 8;
  window.scrollTo({ top: Math.max(0, top), behavior: scrollBehavior(smooth) });
}

/**
 * After tuning from the guide, bring the player back on screen: the engine only starts playback while at
 * least half of the player is visible.
 */
export function revealPlayer(): void {
  const screen = document.getElementById('screen');
  if (!screen) return;
  const r = screen.getBoundingClientRect();
  const visible = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, headerOffset()));
  if (r.height && visible / r.height >= 0.6) return;
  scrollPageTo(document.getElementById('stage') ?? screen, true, false);
}

/**
 * Static YouTube thumbnail (16:9 mqdefault, shown whole at its own ratio). Decorative: the surrounding
 * control always carries the text. Removed if it fails to load, or when YouTube answers with its
 * 120×90 "no thumbnail" stand-in (a real mqdefault is 320×180): the card's own placeholder shows instead.
 */
export function thumbImage(episode: Pick<Episode, 'id'>, className: string, width = 320, height = 180): HTMLImageElement | null {
  const src = thumbUrl(episode.id);
  if (!src) return null;
  const img = h('img', {
    class: className,
    src,
    alt: '',
    width,
    height,
    loading: 'lazy',
    decoding: 'async',
    draggable: false,
  });
  img.addEventListener('error', () => img.remove(), { once: true });
  img.addEventListener(
    'load',
    () => {
      if (img.naturalWidth > 0 && img.naturalWidth <= 120) img.remove();
    },
    { once: true },
  );
  return img;
}
