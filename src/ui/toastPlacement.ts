/**
 * Where the toast stack goes so that it never covers the YouTube player (nothing may be drawn over the video).
 *
 * Bottom-center (the stylesheet's position) is the default. When that spot would intersect the player, the first
 * candidate that fits on screen without touching it wins: top-right below the header, then right below the player
 * (in the squeeze-back fullscreen that is the bottom bar). When the player fills the viewport, the stack is parked
 * below the visible area: its live region still announces the message, but nothing is painted over the video.
 *
 * Pure (no DOM access) — see toastPlacement.test.ts. overlay.ts measures the page and applies the result.
 */

export interface Box {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ToastLayoutInput {
  /** Viewport size (CSS px). */
  viewport: { width: number; height: number };
  /** Size of the toast stack. */
  size: { width: number; height: number };
  /** Area that must stay uncovered (`#screen` while a video shows), or null. */
  avoid: Box | null;
  /** Bottom edge of the sticky header (0 when there is none, e.g. in the browser's fullscreen). */
  topInset: number;
  /** Distance of the default (CSS) stack from the bottom edge: margin + safe area. */
  bottomInset: number;
  /** Space kept between the stack and the header, the screen edges or the avoided area. */
  gap: number;
}

export type ToastPlacement =
  /** The stylesheet's own position: bottom-center. */
  | { anchor: 'bottom' }
  | { anchor: 'top'; align: 'center' | 'end'; top: number };

export function intersects(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

export function placeToasts(input: ToastLayoutInput): ToastPlacement {
  const { viewport: vp, size, avoid, gap } = input;
  const centerLeft = (vp.width - size.width) / 2;
  const centered = (top: number): Box => ({ top, bottom: top + size.height, left: centerLeft, right: centerLeft + size.width });

  if (!avoid || !intersects(centered(vp.height - input.bottomInset - size.height), avoid)) return { anchor: 'bottom' };

  const topEnd = input.topInset + gap;
  // Below the player: `gap` away from it, or centred in a narrower strip (the fullscreen bar), never under gap/2.
  const below = avoid.bottom + Math.min(gap, (vp.height - avoid.bottom - size.height) / 2);
  const candidates: [ToastPlacement, Box][] = [
    [
      { anchor: 'top', align: 'end', top: topEnd },
      { top: topEnd, bottom: topEnd + size.height, left: vp.width - gap - size.width, right: vp.width - gap },
    ],
    [{ anchor: 'top', align: 'center', top: below }, centered(below)],
  ];
  const onScreen = (box: Box) =>
    box.top >= input.topInset && box.bottom <= vp.height - gap / 2 && box.left >= 0 && box.right <= vp.width;
  for (const [placement, box] of candidates) {
    if (onScreen(box) && !intersects(box, avoid)) return placement;
  }
  return { anchor: 'top', align: 'center', top: Math.max(vp.height, avoid.bottom) + gap };
}
