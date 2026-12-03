import { describe, expect, it } from 'vitest';
import { MINUTE } from './model';
import {
  MAX_REMINDERS,
  REMINDER_GRACE,
  REMINDER_LEAD,
  canRemind,
  dueReminders,
  hasReminder,
  nextAlertAt,
  parseReminder,
  pruneFired,
  pruneReminders,
  reminderKey,
  toggleReminder,
} from './reminders';

const T = 1_800_000_000_000;
const k = (start: number, channel = 'chiquinha-kids') => reminderKey(channel, start);

describe('reminder keys', () => {
  it('parses keys and rejects garbage', () => {
    expect(parseReminder(k(T))).toEqual({ key: `chiquinha-kids|${T}`, channelId: 'chiquinha-kids', start: T });
    expect(parseReminder('garbage')).toBeNull();
    expect(parseReminder('x|soon')).toBeNull();
  });

  it('checks membership', () => {
    expect(hasReminder([k(T)], 'chiquinha-kids', T)).toBe(true);
    expect(hasReminder([k(T)], 'chiquinha-kids', T + 1)).toBe(false);
  });

  it('allows reminders only before the start', () => {
    expect(canRemind(T, T - 1)).toBe(true);
    expect(canRemind(T, T)).toBe(false);
  });
});

describe('toggleReminder', () => {
  it('adds newest first and removes on the second toggle', () => {
    const one = toggleReminder([], k(T));
    const two = toggleReminder(one, k(T + 1));
    expect(two).toEqual([k(T + 1), k(T)]);
    expect(toggleReminder(two, k(T))).toEqual([k(T + 1)]);
  });

  it('caps the list', () => {
    let list: string[] = [];
    for (let i = 0; i < MAX_REMINDERS + 5; i++) list = toggleReminder(list, k(T + i));
    expect(list).toHaveLength(MAX_REMINDERS);
    expect(list[0]).toBe(k(T + MAX_REMINDERS + 4));
  });
});

describe('dueReminders', () => {
  const list = [k(T + 10 * MINUTE), k(T), 'bad', k(T + 30_000, 'lofi')];

  it('fires one minute before the start, sorted by start', () => {
    expect(dueReminders(list, T - REMINDER_LEAD - 1, new Set())).toEqual([]);
    expect(dueReminders(list, T - REMINDER_LEAD, new Set()).map((r) => r.key)).toEqual([k(T)]);
    expect(dueReminders(list, T, new Set()).map((r) => r.key)).toEqual([k(T), k(T + 30_000, 'lofi')]);
  });

  it('still fires late, inside the grace period (the app was closed)', () => {
    expect(dueReminders([k(T)], T + REMINDER_GRACE - 1, new Set()).map((r) => r.key)).toEqual([k(T)]);
    expect(dueReminders([k(T)], T + REMINDER_GRACE, new Set())).toEqual([]);
  });

  it('never fires twice', () => {
    expect(dueReminders([k(T)], T, new Set([k(T)]))).toEqual([]);
  });
});

describe('pruneReminders', () => {
  it('drops malformed, expired and fired-and-started reminders', () => {
    const list = [k(T), k(T + 20 * MINUTE), 'bad', k(T - REMINDER_GRACE - 1)];
    expect(pruneReminders(list, T - 1, new Set([k(T)]))).toEqual([k(T), k(T + 20 * MINUTE)]);
    expect(pruneReminders(list, T, new Set([k(T)]))).toEqual([k(T + 20 * MINUTE)]);
    // Not fired yet (e.g. tab hidden without notifications): kept during the grace period.
    expect(pruneReminders(list, T + MINUTE, new Set())).toEqual([k(T), k(T + 20 * MINUTE)]);
  });

  it('keeps only fired keys still in the list', () => {
    expect(pruneFired(new Set([k(T), k(T + 1)]), [k(T + 1), k(T + 2)])).toEqual([k(T + 1)]);
  });
});

describe('nextAlertAt', () => {
  it('returns the next alert time (or now when overdue)', () => {
    expect(nextAlertAt([k(T + 10 * MINUTE), k(T)], T - 5 * MINUTE, new Set())).toBe(T - REMINDER_LEAD);
    expect(nextAlertAt([k(T)], T, new Set())).toBe(T);
    expect(nextAlertAt([k(T)], T, new Set([k(T)]))).toBeNull();
    expect(nextAlertAt([], T, new Set())).toBeNull();
  });
});
