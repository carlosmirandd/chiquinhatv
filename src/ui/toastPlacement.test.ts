import { describe, expect, it } from 'vitest';
import { intersects, placeToasts, type Box, type ToastLayoutInput } from './toastPlacement';

const VP = { width: 1280, height: 800 };
const GAP = 12;

const base = (over: Partial<ToastLayoutInput> = {}): ToastLayoutInput => ({
  viewport: VP,
  size: { width: 320, height: 48 },
  avoid: null,
  topInset: 64,
  bottomInset: 24,
  gap: GAP,
  ...over,
});

const box = (top: number, left: number, bottom: number, right: number): Box => ({ top, left, bottom, right });

describe('intersects', () => {
  it('needs an overlap on both axes', () => {
    expect(intersects(box(0, 0, 10, 10), box(5, 5, 15, 15))).toBe(true);
    expect(intersects(box(0, 0, 10, 10), box(10, 0, 20, 10))).toBe(false); // touching edges
    expect(intersects(box(0, 0, 10, 10), box(0, 20, 10, 30))).toBe(false);
  });
});

describe('placeToasts', () => {
  it('keeps the stylesheet position (bottom-center) when nothing must be avoided', () => {
    expect(placeToasts(base())).toEqual({ anchor: 'bottom' });
  });

  it('keeps bottom-center when the player is elsewhere (desktop: player at the top left)', () => {
    expect(placeToasts(base({ avoid: box(72, 40, 560, 860) }))).toEqual({ anchor: 'bottom' });
  });

  it('keeps bottom-center when the player scrolled out of view', () => {
    expect(placeToasts(base({ avoid: box(-700, 0, -100, 1280) }))).toEqual({ anchor: 'bottom' });
  });

  it('keeps bottom-center inside a tall fullscreen bar', () => {
    expect(placeToasts(base({ avoid: box(0, 0, 680, 1280), topInset: 0 }))).toEqual({ anchor: 'bottom' });
  });

  it('moves to the top-right below the header when bottom-center would cover the player', () => {
    // The player reaches the bottom of the viewport on the left; the corner under the header on the right is free.
    expect(placeToasts(base({ avoid: box(80, 0, 790, 900) }))).toEqual({ anchor: 'top', align: 'end', top: 64 + GAP });
  });

  it('goes right below the player when the corner is taken', () => {
    // Full-width player under the header; the bottom-center spot (high bottom inset) would touch it.
    expect(placeToasts(base({ avoid: box(40, 0, 560, 1280), bottomInset: 260 }))).toEqual({
      anchor: 'top',
      align: 'center',
      top: 560 + GAP,
    });
  });

  it('centres the stack in a short fullscreen bar under the video', () => {
    // Squeeze-back fullscreen: no header, the video fills the top, a 60 px bar below it.
    const p = placeToasts(base({ avoid: box(0, 0, 740, 1280), topInset: 0 }));
    expect(p).toEqual({ anchor: 'top', align: 'center', top: 746 });
  });

  it('parks the stack below the viewport when the player fills it (never over the video)', () => {
    expect(placeToasts(base({ avoid: box(64, 0, 800, 1280) }))).toEqual({ anchor: 'top', align: 'center', top: 800 + GAP });
    // 40 px left under the player: the stack (48 px) does not fit there either.
    expect(placeToasts(base({ avoid: box(40, 0, 760, 1280) }))).toEqual({ anchor: 'top', align: 'center', top: 800 + GAP });
  });

  it('never returns a spot that intersects the avoided area', () => {
    const sizes = [
      { width: 300, height: 44 },
      { width: 520, height: 140 },
    ];
    const viewports = [VP, { width: 375, height: 812 }, { width: 812, height: 375 }];
    const players = [
      box(64, 0, 300, 375),
      box(0, 0, 600, 1280),
      box(72, 186, 335, 626),
      box(100, 900, 400, 1280),
      box(0, 0, 740, 1280),
      box(-50, 0, 790, 1280),
    ];
    for (const viewport of viewports) {
      for (const size of sizes) {
        for (const avoid of players) {
          const p = placeToasts(base({ size, avoid, viewport }));
          const left = p.anchor === 'top' && p.align === 'end' ? viewport.width - GAP - size.width : (viewport.width - size.width) / 2;
          const top = p.anchor === 'top' ? p.top : viewport.height - 24 - size.height;
          expect(intersects(box(top, left, top + size.height, left + size.width), avoid)).toBe(false);
        }
      }
    }
  });
});
