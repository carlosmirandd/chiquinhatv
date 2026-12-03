/**
 * Spatial navigation for TV mode: the arrow keys move focus to the nearest focusable element in that direction,
 * so every control is reachable with a remote that only has arrows + OK + Back.
 *
 * The geometry (`pickNext`) is pure and unit-tested; it follows the distance function of the CSS Spatial
 * Navigation draft (the one Chromium's spatnav uses): A + B + w·C − D, where A is the euclidean distance between
 * the closest edges, B the distance along the direction, C the orthogonal offset (weighted heavily for left/right
 * so rows stay rows) and D rewards overlapping boxes.
 *
 * The DOM layer skips anything disabled, hidden, inert, aria-hidden or zero-sized, and leaves composite widgets
 * alone: inside a [role=grid] the guide's own roving focus handles the arrows.
 */
import type { Direction } from './keys';

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Candidate<T> {
  box: Box;
  item: T;
  /**
   * Pinned UI (the sticky header, toasts) is always on screen, so geometrically it is "close" to everything:
   * vertical moves pick it only when nothing else lies in that direction.
   */
  pinned?: boolean;
}

/** Overlap tolerance in px (rounding, 1px borders). */
const EPS = 2;
const PINNED_PENALTY = 1e6;

function axis(box: Box, horizontal: boolean): { start: number; end: number; oStart: number; oEnd: number } {
  return horizontal
    ? { start: box.left, end: box.right, oStart: box.top, oEnd: box.bottom }
    : { start: box.top, end: box.bottom, oStart: box.left, oEnd: box.right };
}

/**
 * Distance from `from` to `to` when moving in `dir` (lower is better), or null when `to` is not in that direction.
 * `loose` accepts boxes that overlap `from` as long as their centre lies further in the direction.
 */
export function directionalDistance(from: Box, to: Box, dir: Direction, loose = false): number | null {
  const horizontal = dir === 'left' || dir === 'right';
  const forward = dir === 'right' || dir === 'down';
  const f = axis(from, horizontal);
  const c = axis(to, horizontal);

  const gap = forward ? c.start - f.end : f.start - c.end;
  if (loose) {
    const fCenter = (f.start + f.end) / 2;
    const cCenter = (c.start + c.end) / 2;
    if ((forward ? cCenter - fCenter : fCenter - cCenter) <= EPS) return null;
  } else if (gap < -EPS) {
    return null;
  }

  const along = Math.max(0, gap);
  const orthogonal = Math.max(0, c.oStart - f.oEnd, f.oStart - c.oEnd);
  const euclidean = Math.hypot(along, orthogonal);
  const weight = horizontal ? 30 : 2;

  const overlapW = Math.max(0, Math.min(from.right, to.right) - Math.max(from.left, to.left));
  const overlapH = Math.max(0, Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top));
  const overlap = Math.sqrt(overlapW * overlapH);

  // Tie-breaker: among equally close boxes prefer the one aligned with the start of `from`
  // (e.g. moving down from a wide button onto a row of small ones picks the first, not a random one).
  const align = Math.abs(c.oStart - f.oStart) * 0.001;

  return euclidean + along + weight * orthogonal - overlap + align;
}

/** The best candidate in direction `dir`, or null. */
export function pickNext<T>(
  from: Box,
  candidates: readonly Candidate<T>[],
  dir: Direction,
  fromPinned = false,
): T | null {
  const vertical = dir === 'up' || dir === 'down';
  const run = (loose: boolean): T | null => {
    let best: T | null = null;
    let bestScore = Infinity;
    for (const c of candidates) {
      const d = directionalDistance(from, c.box, dir, loose);
      if (d === null) continue;
      const score = d + (vertical && c.pinned && !fromPinned ? PINNED_PENALTY : 0);
      if (score < bestScore) {
        bestScore = score;
        best = c.item;
      }
    }
    return best;
  };
  return run(false) ?? run(true);
}

// ---------------------------------------------------------------------------------------------------------------
// DOM layer

const FOCUSABLE =
  'a[href], area[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex], [contenteditable]:not([contenteditable="false"])';

/** Marks the element that stands for "the player area" (focusable with tabindex=-1, see tv.ts). */
export const HOME_ATTR = 'data-tv-home';

/** Pinned containers: always visible whatever the scroll position. */
const PINNED = '#app-header, .toasts';

function isVisible(el: HTMLElement, rect: DOMRect): boolean {
  if (rect.width < 2 || rect.height < 2) return false; // collapsed, or .visually-hidden (1×1)
  // Entirely above/left of the document (e.g. the skip link parked at top: -100px).
  if (rect.bottom + window.scrollY <= 0 || rect.right + window.scrollX <= 0) return false;
  const withApi = el as HTMLElement & { checkVisibility?: (opts?: Record<string, boolean>) => boolean };
  if (typeof withApi.checkVisibility === 'function') {
    return withApi.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true });
  }
  return getComputedStyle(el).visibility !== 'hidden';
}

/** True when the element can receive focus through arrow navigation. */
export function isNavigable(el: HTMLElement): boolean {
  if (el.tagName === 'IFRAME') return false; // the YouTube player never takes remote focus
  if (el.matches(':disabled')) return false;
  if (el.tabIndex < 0 && !el.hasAttribute(HOME_ATTR)) return false;
  if (el.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  return isVisible(el, el.getBoundingClientRect());
}

/** Navigable elements inside `scope`, in document order. */
export function navigableElements(scope: ParentNode = document): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const el of scope.querySelectorAll<HTMLElement>(FOCUSABLE)) if (isNavigable(el)) out.push(el);
  // The player area is a stop of its own only while it shows no controls (own screens have buttons).
  const home = scope.querySelector<HTMLElement>(`[${HOME_ATTR}]`);
  if (home && !out.some((el) => home.contains(el)) && isVisible(home, home.getBoundingClientRect()))
    out.push(home);
  return out;
}

/** The top-most open sheet (overlay.ts renders `.sheet-backdrop > .sheet`), or null. */
export function topSheet(): HTMLElement | null {
  const backdrops = document.querySelectorAll<HTMLElement>('.sheet-backdrop');
  const last = backdrops[backdrops.length - 1];
  return last?.querySelector<HTMLElement>('.sheet') ?? null;
}

function toBox(r: DOMRect): Box {
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

function scrollBehavior(): ScrollBehavior {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : 'smooth';
}

/** Focus an element and bring it into view (respecting `scroll-padding` for the sticky header). */
export function focusElement(el: HTMLElement): void {
  el.focus({ preventScroll: true });
  try {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: scrollBehavior() });
  } catch {
    el.scrollIntoView(false);
  }
}

function canScroll(el: HTMLElement, dir: Direction): boolean {
  if (dir === 'down') return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  if (dir === 'up') return el.scrollTop > 0;
  return false;
}

/** Scroll a step (≈ 40% of the visible height) inside a sheet or the page. */
function scrollStep(container: HTMLElement | null, dir: Direction): boolean {
  if (dir !== 'up' && dir !== 'down') return false;
  const sign = dir === 'down' ? 1 : -1;
  if (container) {
    if (!canScroll(container, dir)) return false;
    container.scrollBy({ top: sign * container.clientHeight * 0.4, behavior: scrollBehavior() });
    return true;
  }
  const root = document.scrollingElement as HTMLElement | null;
  if (!root || !canScroll(root, dir)) return false;
  window.scrollBy({ top: sign * window.innerHeight * 0.4, behavior: scrollBehavior() });
  return true;
}

function intersects(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

export interface MoveOptions {
  /** Restrict the search (e.g. to the open sheet). Default: the whole document. */
  scope?: HTMLElement | null;
  /** Start from this element instead of document.activeElement. */
  from?: HTMLElement | null;
}

/**
 * Move focus in `dir`. Returns true when something happened (focus moved or the container scrolled), false when
 * there is nothing in that direction (and nothing left to scroll).
 */
export function moveFocus(dir: Direction, opts: MoveOptions = {}): boolean {
  const scope = opts.scope ?? null;
  const active = opts.from ?? (document.activeElement as HTMLElement | null);
  const from = active && active !== document.body && active !== document.documentElement ? active : null;
  const elements = navigableElements(scope ?? document);

  if (!from || (scope && !scope.contains(from))) {
    const first = elements[0];
    if (first) {
      focusElement(first);
      return true;
    }
    return scrollStep(scope, dir);
  }

  const fromPinned = !!from.closest(PINNED);
  const candidates: Candidate<HTMLElement>[] = [];
  for (const el of elements) {
    if (el === from || el.contains(from)) continue;
    candidates.push({ box: toBox(el.getBoundingClientRect()), item: el, pinned: !!el.closest(PINNED) });
  }
  const next = pickNext(toBox(from.getBoundingClientRect()), candidates, dir, fromPinned);

  if (next && scope) {
    // Inside a sheet with long text (e.g. the shortcuts table), reveal the text before jumping past it.
    const view = toBox(scope.getBoundingClientRect());
    if (!intersects(toBox(next.getBoundingClientRect()), view) && scrollStep(scope, dir)) return true;
  }
  if (next) {
    focusElement(next);
    return true;
  }
  return scrollStep(scope, dir);
}
