/**
 * DOM-free helpers of the header (unit-tested in logic.test.ts).
 */
import type { ThemePref } from '../../state/store';
import type { Channel } from '../../types';

/** The theme button cycles automatic → light → dark → automatic. */
export const THEME_ORDER: readonly ThemePref[] = ['auto', 'light', 'dark'];

export function nextTheme(current: ThemePref): ThemePref {
  const i = THEME_ORDER.indexOf(current);
  return THEME_ORDER[(i + 1) % THEME_ORDER.length] ?? 'auto';
}

/** Icon that represents each theme preference (names from src/ui/icons.ts). */
export const THEME_ICON = { auto: 'contrast', light: 'sun', dark: 'moon' } as const satisfies Record<ThemePref, string>;

/** Whole minutes since the epoch: the clock only re-renders when this changes. */
export function minuteKey(ms: number): number {
  return Math.floor(ms / 60_000);
}

/** The builder entry reads "Meus canais" once the viewer has created a channel, "Criar canal" before that. */
export function hasUserChannels(channels: readonly Channel[]): boolean {
  return channels.some((c) => c.user === true);
}

/** Which nav entry is current, from how far the guide section is scrolled. */
export type HeaderSection = 'live' | 'guide';

/**
 * The guide counts as current once its top edge has crossed the middle of the viewport (below the header).
 * `guideTop` is the guide's top relative to the viewport (getBoundingClientRect().top).
 */
export function currentSection(guideTop: number, viewportHeight: number, headerHeight: number): HeaderSection {
  const line = headerHeight + (viewportHeight - headerHeight) / 2;
  return guideTop <= line ? 'guide' : 'live';
}
