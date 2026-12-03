import { describe, expect, it } from 'vitest';
import type { Channel } from '../../types';
import { currentSection, hasUserChannels, minuteKey, nextTheme, THEME_ICON, THEME_ORDER } from './logic';

const channel = (id: string, user?: boolean): Channel => ({
  id,
  number: user ? 900 : 101,
  name: id,
  lang: 'pt',
  category: user ? 'mine' : 'kids',
  timezone: 'America/Sao_Paulo',
  schedule: [],
  fallback: 'x',
  ...(user ? { user } : {}),
});

describe('header logic', () => {
  it('cycles the theme auto → light → dark → auto', () => {
    expect(nextTheme('auto')).toBe('light');
    expect(nextTheme('light')).toBe('dark');
    expect(nextTheme('dark')).toBe('auto');
  });

  it('has an icon for every theme', () => {
    for (const theme of THEME_ORDER) expect(THEME_ICON[theme]).toBeTruthy();
  });

  it('changes the minute key exactly at the minute boundary', () => {
    const t = Date.UTC(2026, 11, 3, 22, 54, 59, 999);
    expect(minuteKey(t + 1)).toBe(minuteKey(t) + 1);
    expect(minuteKey(t - 58_000)).toBe(minuteKey(t));
  });

  it('detects channels created by the viewer', () => {
    expect(hasUserChannels([])).toBe(false);
    expect(hasUserChannels([channel('a')])).toBe(false);
    expect(hasUserChannels([channel('a'), channel('mine', true)])).toBe(true);
  });

  it('marks the guide as current once it reaches the middle of the viewport', () => {
    // viewport 1000px, header 64px → middle line at 532px
    expect(currentSection(900, 1000, 64)).toBe('live');
    expect(currentSection(533, 1000, 64)).toBe('live');
    expect(currentSection(532, 1000, 64)).toBe('guide');
    expect(currentSection(-400, 1000, 64)).toBe('guide');
  });
});
