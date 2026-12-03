/**
 * Program reminders — pure rules (the in-app engine lives in reminderEngine.ts).
 *
 * A reminder is just a key `${channelId}|${start}` in `store.reminders` (persisted on this device only).
 * It fires once, `REMINDER_LEAD` before the start; if the app was not open at that moment it still fires
 * up to `REMINDER_GRACE` after the start ("já começou"). After that it is cleaned up.
 */
import { MINUTE, airingKey, parseAiringKey } from './model';

export const REMINDER_LEAD = MINUTE;
export const REMINDER_GRACE = 10 * MINUTE;
/** Upper bound of stored reminders (keeps the persisted prefs small). */
export const MAX_REMINDERS = 60;

export interface Reminder {
  key: string;
  channelId: string;
  start: number;
}

export const reminderKey = airingKey;

export function parseReminder(key: string): Reminder | null {
  const parsed = parseAiringKey(key);
  return parsed ? { key, ...parsed } : null;
}

export function hasReminder(list: readonly string[], channelId: string, start: number): boolean {
  return list.includes(reminderKey(channelId, start));
}

/** A reminder makes sense only for something that has not started yet. */
export function canRemind(start: number, now: number): boolean {
  return start > now;
}

/** Adds or removes a key. Newest first, deduplicated, capped. */
export function toggleReminder(list: readonly string[], key: string): string[] {
  if (list.includes(key)) return list.filter((k) => k !== key);
  return [key, ...list.filter((k) => k !== key)].slice(0, MAX_REMINDERS);
}

/** Reminders whose alert is due at `now` and that did not fire yet. */
export function dueReminders(
  list: readonly string[],
  now: number,
  fired: ReadonlySet<string>,
  lead = REMINDER_LEAD,
  grace = REMINDER_GRACE,
): Reminder[] {
  const out: Reminder[] = [];
  for (const key of list) {
    const r = parseReminder(key);
    if (r && !fired.has(key) && now >= r.start - lead && now < r.start + grace) out.push(r);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Drops malformed keys, reminders that are over, and fired ones whose program has started. */
export function pruneReminders(list: readonly string[], now: number, fired: ReadonlySet<string>, grace = REMINDER_GRACE): string[] {
  return list.filter((key) => {
    const r = parseReminder(key);
    if (!r) return false;
    if (now >= r.start + grace) return false;
    return !(fired.has(key) && now >= r.start);
  });
}

/** Where a due reminder's channel stands in this window: allowed, not allowed in this mode (kids), or gone. */
export type ReminderTarget = 'ok' | 'blocked' | 'missing';

/**
 * What to do with a due reminder:
 *   'toast'   visible tab: an in-app toast
 *   'notify'  hidden tab with system notifications on
 *   'wait'    stays pending (not fired): nobody would see it (hidden tab, no notifications), or its channel is not
 *             allowed here (kids mode, a grown-up channel: silent, so a child never sees its title, and not used up,
 *             so it can still alert in normal mode inside the grace period; it expires as usual after that)
 *   'drop'    its channel no longer exists: mark it fired, say nothing
 */
export function reminderAlert(target: ReminderTarget, hidden: boolean, notify: boolean): 'toast' | 'notify' | 'wait' | 'drop' {
  if (target === 'missing') return 'drop';
  if (target === 'blocked') return 'wait';
  if (!hidden) return 'toast';
  return notify ? 'notify' : 'wait';
}

/** Fired keys as stored (by this or another window of the app): strings only, anything else ignored. */
export function firedKeys(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((k): k is string => typeof k === 'string') : [];
}

/** Fired keys worth remembering: only those still in the list (bounded by it). */
export function pruneFired(fired: Iterable<string>, list: readonly string[]): string[] {
  const keep = new Set(list);
  return [...fired].filter((k) => keep.has(k));
}

/** When the next alert is due (to schedule a timer while the tab is in the background), or null. */
export function nextAlertAt(list: readonly string[], now: number, fired: ReadonlySet<string>, lead = REMINDER_LEAD): number | null {
  let next: number | null = null;
  for (const key of list) {
    const r = parseReminder(key);
    if (!r || fired.has(key)) continue;
    const at = Math.max(now, r.start - lead);
    if (next === null || at < next) next = at;
  }
  return next;
}
