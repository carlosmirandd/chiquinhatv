import { describe, expect, it } from 'vitest';
import { MINUTE } from './model';
import {
  MAX_REMINDERS,
  REMINDER_GRACE,
  REMINDER_LEAD,
  canRemind,
  dueReminders,
  firedKeys,
  hasReminder,
  nextAlertAt,
  parseReminder,
  pruneFired,
  pruneReminders,
  reminderAlert,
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

describe('reminderAlert', () => {
  it('toasts in a visible tab and notifies in a hidden one only when notifications are on', () => {
    expect(reminderAlert('ok', false, false)).toBe('toast');
    expect(reminderAlert('ok', false, true)).toBe('toast');
    expect(reminderAlert('ok', true, true)).toBe('notify');
    // Hidden, no notifications: nobody would see it, so it waits (unfired) for the tab to come back.
    expect(reminderAlert('ok', true, false)).toBe('wait');
  });

  it('stays silent and pending for a channel not allowed here (kids mode, grown-up channel)', () => {
    // No toast and no notification in kids mode, visible or not, and the reminder is not used up:
    // it can still alert in normal mode inside the grace period.
    expect(reminderAlert('blocked', false, false)).toBe('wait');
    expect(reminderAlert('blocked', false, true)).toBe('wait');
    expect(reminderAlert('blocked', true, true)).toBe('wait');
  });

  it('drops reminders of channels that no longer exist', () => {
    expect(reminderAlert('missing', false, true)).toBe('drop');
    expect(reminderAlert('missing', true, false)).toBe('drop');
  });

  it('a waiting reminder is kept until its grace period ends (never deleted early)', () => {
    // Not fired: pruneReminders keeps it after the start, until start + grace.
    expect(pruneReminders([k(T)], T + MINUTE, new Set())).toEqual([k(T)]);
    expect(dueReminders([k(T)], T + MINUTE, new Set()).map((r) => r.key)).toEqual([k(T)]);
    expect(pruneReminders([k(T)], T + REMINDER_GRACE, new Set())).toEqual([]);
  });
});

describe('firedKeys', () => {
  it('reads the fired keys another window stored, ignoring anything else', () => {
    expect(firedKeys([k(T), k(T + 1)])).toEqual([k(T), k(T + 1)]);
    expect(firedKeys([k(T), 3, null, { x: 1 }])).toEqual([k(T)]);
    expect(firedKeys(null)).toEqual([]);
    expect(firedKeys({ 0: k(T) })).toEqual([]);
    expect(firedKeys('k')).toEqual([]);
  });

  it('a claim from another window means the reminder is not due here', () => {
    const fired = new Set(firedKeys([k(T)]));
    expect(dueReminders([k(T)], T - REMINDER_LEAD, fired)).toEqual([]);
  });
});
