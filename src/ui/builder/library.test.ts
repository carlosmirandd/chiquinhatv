import { describe, expect, it } from 'vitest';
import { emptyPrograms, LIMITS, type UserChannel } from '../../data/userChannels';
import { planRestore } from './library';

const NOW = Date.parse('2026-12-03T15:00:00-03:00');

function channel(id: string, number: number): UserChannel {
  return {
    id,
    number,
    name: `Canal ${number}`,
    emoji: '📺',
    color: '#ffd6a5',
    lang: 'pt',
    timezone: 'America/Sao_Paulo',
    mode: 'loop',
    sources: [],
    videos: [],
    programs: emptyPrograms(),
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const takenBy = (list: readonly UserChannel[], curated: number[] = []) =>
  new Set([...curated, ...list.map((c) => c.number)]);
let ids = 0;
const freshId = () => `u-fresh${++ids}`;

describe('undo of a deleted channel (planRestore)', () => {
  it('puts the channel back at its old place, with its id and number', () => {
    const removed = { channel: channel('u-b', 902), index: 1 };
    const list = [channel('u-a', 901), channel('u-c', 903)];
    const plan = planRestore(list, removed, { limit: LIMITS.channels, taken: takenBy(list), freshId });
    expect(plan?.channel).toBe(removed.channel);
    expect(plan?.channels.map((c) => c.id)).toEqual(['u-a', 'u-b', 'u-c']);
  });

  it('refuses when the list is already full (a channel was created or duplicated meanwhile)', () => {
    const list = Array.from({ length: LIMITS.channels }, (_, i) => channel(`u-${i}`, 900 + i));
    const removed = { channel: channel('u-gone', 990), index: 3 };
    expect(planRestore(list, removed, { limit: LIMITS.channels, taken: takenBy(list), freshId })).toBeNull();
  });

  it('never replaces a channel that took the same id meanwhile (an imported share link): the undo gets a new id', () => {
    const imported = channel('u-b', 905);
    const list = [channel('u-a', 901), imported];
    const removed = { channel: channel('u-b', 902), index: 1 };
    const plan = planRestore(list, removed, { limit: LIMITS.channels, taken: takenBy(list), freshId })!;
    expect(plan.channels).toHaveLength(3);
    expect(plan.channels).toContain(imported);
    expect(plan.channel.id).not.toBe('u-b');
    expect(plan.channel.number).toBe(902);
    expect(new Set(plan.channels.map((c) => c.id)).size).toBe(3);
  });

  it('takes the first free number when its own was taken meanwhile', () => {
    const list = [channel('u-a', 901), channel('u-new', 902)];
    const removed = { channel: channel('u-b', 902), index: 1 };
    const plan = planRestore(list, removed, {
      limit: LIMITS.channels,
      taken: takenBy(list, [900]),
      freshId,
    })!;
    expect(plan.channel.number).toBe(903);
    expect(plan.channel.id).toBe('u-b');
  });
});
