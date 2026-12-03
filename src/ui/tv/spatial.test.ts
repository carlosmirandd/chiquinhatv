import { describe, expect, it } from 'vitest';
import { directionalDistance, pickNext, type Box, type Candidate } from './spatial';

const box = (left: number, top: number, width: number, height: number): Box => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

const items = (entries: Record<string, Box>, pinned: string[] = []): Candidate<string>[] =>
  Object.entries(entries).map(([item, b]) => ({ item, box: b, pinned: pinned.includes(item) }));

describe('directionalDistance', () => {
  it('rejects boxes that are not in the direction', () => {
    const from = box(100, 100, 50, 50);
    expect(directionalDistance(from, box(0, 100, 50, 50), 'right')).toBeNull();
    expect(directionalDistance(from, box(100, 0, 50, 50), 'down')).toBeNull();
    expect(directionalDistance(from, box(200, 100, 50, 50), 'right')).not.toBeNull();
  });

  it('accepts overlapping boxes only in loose mode, by their centres', () => {
    const from = box(0, 0, 100, 40);
    const overlapping = box(60, 0, 100, 40);
    expect(directionalDistance(from, overlapping, 'right')).toBeNull();
    expect(directionalDistance(from, overlapping, 'right', true)).not.toBeNull();
    expect(directionalDistance(from, overlapping, 'left', true)).toBeNull();
  });
});

describe('pickNext', () => {
  // A row of buttons above a two-column area (like header → player + now panel).
  //   [a][b][c]
  //   [   player   ][d]
  //                 [e]
  const layout = {
    a: box(0, 0, 40, 40),
    b: box(60, 0, 40, 40),
    c: box(120, 0, 40, 40),
    player: box(0, 60, 150, 90),
    d: box(170, 60, 60, 40),
    e: box(170, 110, 60, 40),
  };

  it('moves along a row', () => {
    expect(pickNext(layout.a, items(layout), 'right')).toBe('b');
    expect(pickNext(layout.c, items(layout), 'left')).toBe('b');
  });

  it('prefers what lies straight below', () => {
    expect(pickNext(layout.b, items(layout), 'down')).toBe('player');
    expect(pickNext(layout.d, items(layout), 'down')).toBe('e');
  });

  it('keeps to the same row when moving sideways', () => {
    expect(pickNext(layout.player, items(layout), 'right')).toBe('d');
    expect(pickNext(layout.e, items(layout), 'left')).toBe('player');
  });

  it('goes up to the nearest box above', () => {
    expect(pickNext(layout.d, items(layout), 'up')).toBe('c');
  });

  it('returns null when nothing lies in the direction', () => {
    expect(pickNext(layout.a, items(layout), 'up')).toBeNull();
    expect(pickNext(layout.a, items(layout), 'left')).toBeNull();
  });

  it('picks pinned UI (sticky header) only when nothing else is in that direction', () => {
    // The page is scrolled: the header sits at the top of the viewport, the panel is above it (negative y).
    const scrolled = {
      header: box(0, 0, 40, 40),
      panelButton: box(0, -200, 40, 40),
      guideCell: box(0, 300, 40, 40),
    };
    expect(pickNext(scrolled.guideCell, items(scrolled, ['header']), 'up')).toBe('panelButton');
    const onlyHeader = { header: scrolled.header, guideCell: scrolled.guideCell };
    expect(pickNext(scrolled.guideCell, items(onlyHeader, ['header']), 'up')).toBe('header');
  });

  it('moves freely inside the pinned area itself', () => {
    const header = { logo: box(0, 0, 40, 40), menu: box(100, 0, 40, 40) };
    expect(pickNext(header.logo, items(header, ['logo', 'menu']), 'right', true)).toBe('menu');
  });

  it('breaks ties by alignment with the start of the focused box', () => {
    const wide = box(0, 0, 200, 40);
    const row = { first: box(0, 60, 40, 40), second: box(80, 60, 40, 40), third: box(160, 60, 40, 40) };
    expect(pickNext(wide, items(row), 'down')).toBe('first');
  });
});
