import { describe, expect, it } from 'vitest';
import type { Channel } from '../../types';
import { recentChannels } from './recent';

const channel = (id: string, number: number, category: Channel['category'] = 'tech'): Channel => ({
  id,
  number,
  name: id,
  lang: 'pt',
  category,
  timezone: 'America/Sao_Paulo',
  schedule: [],
  fallback: 'none',
});

const CHANNELS = new Map<string, Channel>([
  ['kids', channel('kids', 101, 'kids')],
  ['tech', channel('tech', 201)],
  ['science', channel('science', 301, 'science')],
]);
const lookup = (id: string) => CHANNELS.get(id);

describe('recentChannels', () => {
  it('keeps the order, marks the tuned channel and skips unknown ids', () => {
    const list = recentChannels(['tech', 'gone', 'kids', 'science'], lookup, () => true, 'tech');
    expect(list.map((e) => e.channel.id)).toEqual(['tech', 'kids', 'science']);
    expect(list.map((e) => e.current)).toEqual([true, false, false]);
  });

  it('hides channels that cannot be tuned (kids mode)', () => {
    const list = recentChannels(['tech', 'kids', 'science'], lookup, (c) => c.category === 'kids', 'kids');
    expect(list.map((e) => e.channel.id)).toEqual(['kids']);
  });

  it('drops duplicates', () => {
    const list = recentChannels(['kids', 'kids', 'tech'], lookup, () => true, null);
    expect(list.map((e) => e.channel.id)).toEqual(['kids', 'tech']);
    expect(list.every((e) => !e.current)).toBe(true);
  });
});
