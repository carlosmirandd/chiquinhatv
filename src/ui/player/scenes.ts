/**
 * Decorative scenes of the own screens, drawn with DOM/SVG nodes (no innerHTML) and colored by CSS tokens:
 * the bedtime night sky with the sleeping mascot, the calm "TV time is over" scene and the "no signal" bars.
 * Everything here is aria-hidden; the words live in the screen card next to it.
 * Motion (a slow twinkle, drifting "z"s) is added by CSS only under `prefers-reduced-motion: no-preference`.
 */
import { h } from '../dom';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  ...children: SVGElement[]
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}

/**
 * The ChiquinhaTV mascot (a red TV with pigtail antennas, round glasses and a polka-dot collar).
 * `asleep` closes her eyes and dims her screen.
 */
export function mascot(asleep: boolean): SVGSVGElement {
  const line = (d: string) => svg('path', { d, class: 'player-mascot__line' });
  const eyes = asleep
    ? [line('M41 70 Q48 76 55 70'), line('M73 70 Q80 76 87 70')]
    : [
        svg('circle', { cx: 50, cy: 70, r: 4.5, class: 'player-mascot__ink' }),
        svg('circle', { cx: 82, cy: 70, r: 4.5, class: 'player-mascot__ink' }),
      ];
  return svg(
    'svg',
    {
      viewBox: '0 0 128 128',
      class: `player-mascot${asleep ? ' player-mascot--asleep' : ''}`,
      'aria-hidden': 'true',
      focusable: 'false',
    },
    svg('path', { d: 'M40 34 C30 26 22 14 26 6 C34 8 42 20 46 30 Z', class: 'player-mascot__hair' }),
    svg('path', { d: 'M88 34 C98 26 106 14 102 6 C94 8 86 20 82 30 Z', class: 'player-mascot__hair' }),
    svg('circle', { cx: 44, cy: 31, r: 4.5, class: 'player-mascot__bow' }),
    svg('circle', { cx: 84, cy: 31, r: 4.5, class: 'player-mascot__bow' }),
    svg('rect', { x: 14, y: 34, width: 100, height: 74, rx: 22, class: 'player-mascot__body' }),
    svg('rect', { x: 24, y: 44, width: 80, height: 54, rx: 14, class: 'player-mascot__face' }),
    svg('circle', { cx: 48, cy: 68, r: 13, class: 'player-mascot__glass' }),
    svg('circle', { cx: 80, cy: 68, r: 13, class: 'player-mascot__glass' }),
    line('M61 66 Q64 62 67 66'),
    ...eyes,
    line(asleep ? 'M59 87 Q64 90 69 87' : 'M54 86 Q64 93 74 86'),
    svg('path', { d: 'M40 108 Q52 122 64 112 Q76 122 88 108 Z', class: 'player-mascot__collar' }),
    svg('circle', { cx: 50, cy: 113, r: 1.8, class: 'player-mascot__ink' }),
    svg('circle', { cx: 57, cy: 110, r: 1.8, class: 'player-mascot__ink' }),
    svg('circle', { cx: 71, cy: 110, r: 1.8, class: 'player-mascot__ink' }),
    svg('circle', { cx: 78, cy: 113, r: 1.8, class: 'player-mascot__ink' }),
  );
}

/** Fixed star positions (x %, y %, size px, twinkle delay s): the same calm sky every night. */
const STARS: readonly [number, number, number, number][] = [
  [6, 14, 3, 0],
  [14, 46, 2, 2.4],
  [22, 9, 2, 4.1],
  [31, 30, 3, 1.2],
  [42, 12, 2, 3.3],
  [48, 40, 2, 5.2],
  [57, 20, 3, 0.7],
  [66, 8, 2, 2.9],
  [72, 34, 2, 4.6],
  [86, 44, 3, 1.8],
  [92, 22, 2, 3.7],
  [80, 60, 2, 5.9],
  [9, 70, 2, 2.1],
  [37, 62, 2, 4.4],
];

/** Bedtime: night sky, moon, stars and the mascot asleep with drifting "z"s. */
export function nightScene(): HTMLElement {
  return h(
    'div',
    { class: 'player-scene player-scene--night', attrs: { 'aria-hidden': 'true' } },
    h('span', { class: 'player-scene__moon' }),
    STARS.map(([x, y, size, delay]) =>
      h('span', {
        class: 'player-scene__star',
        style: { '--x': `${x}%`, '--y': `${y}%`, '--size': `${size}px`, '--delay': `${delay}s` },
      }),
    ),
    h(
      'div',
      { class: 'player-scene__sleeper' },
      mascot(true),
      h('span', { class: 'player-scene__z', style: { '--i': '0' }, text: 'z' }),
      h('span', { class: 'player-scene__z', style: { '--i': '1' }, text: 'z' }),
      h('span', { class: 'player-scene__z', style: { '--i': '2' }, text: 'z' }),
    ),
  );
}

/** Screen-time limit: a quiet sunset with the mascot resting (awake, smiling). */
export function restScene(): HTMLElement {
  return h(
    'div',
    { class: 'player-scene player-scene--rest', attrs: { 'aria-hidden': 'true' } },
    h('span', { class: 'player-scene__sun' }),
    h('span', { class: 'player-scene__hill player-scene__hill--back' }),
    h('span', { class: 'player-scene__hill' }),
    h('div', { class: 'player-scene__sleeper' }, mascot(false)),
  );
}

/** Static "no signal" color bars (never animated: no flashing). */
export function colorBars(): HTMLElement {
  return h(
    'div',
    { class: 'player-bars', attrs: { 'aria-hidden': 'true' } },
    Array.from({ length: 7 }, (_, i) => h('span', { class: `player-bars__bar player-bars__bar--${i + 1}` })),
  );
}
