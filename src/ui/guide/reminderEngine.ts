/**
 * In-app reminder engine. No server and no push: reminders live in `store.reminders` and are checked on
 * every tick of the app clock. One minute before the start a toast offers "Assistir".
 *
 * System notifications are strictly opt-in: only after the viewer presses the button in the program sheet
 * (the permission request happens inside that click). Only then, and only while the tab is in the
 * background, a slow timer delivers them (the app clock does not tick in hidden tabs).
 *
 * Kids mode: reminders of grown-up channels stay silent (no toast, no notification) and pending; they are not deleted.
 * Fired keys are shared with the other windows of the app through storage, so one reminder alerts once.
 */
import type { AppContext } from '../../app/context';
import { appUrl } from '../../app/paths';
import { locale, t } from '../../i18n';
import { storage } from '../../state/store';
import type { Channel } from '../../types';
import { toast } from '../overlay';
import * as L from './labels';
import { airingAtTime } from './model';
import { dueReminders, firedKeys, parseReminder, pruneFired, pruneReminders, reminderAlert, type Reminder } from './reminders';

const NOTIFY_KEY = 'chiquinhatv:reminders:notify';
/** System notification tag: `chiquinhatv-reminder:<channelId>|<start>` (public/sw.js relies on it). */
const TAG_PREFIX = 'chiquinhatv-reminder:';
/** Message public/sw.js posts to an open tab when one of our notifications is clicked. */
const SW_CLICK = 'chiquinhatv:notification-click';
const FIRED_KEY = 'chiquinhatv:reminders:fired';
const HIDDEN_CHECK_MS = 20_000;

export type NotifyState = NotificationPermission | 'unsupported';

export function systemNotificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window && window.isSecureContext;
}

export function systemNotificationPermission(): NotifyState {
  return systemNotificationsSupported() ? Notification.permission : 'unsupported';
}

/** True when the viewer opted in on this device and the browser still grants the permission. */
export function systemNotificationsOn(): boolean {
  return systemNotificationPermission() === 'granted' && storage.read<boolean>(NOTIFY_KEY, false);
}

/** Must be called from a click handler (browsers require a user gesture for the permission prompt). */
export async function enableSystemNotifications(): Promise<NotifyState> {
  if (!systemNotificationsSupported()) return 'unsupported';
  let permission: NotificationPermission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      return 'denied';
    }
  }
  storage.write(NOTIFY_KEY, permission === 'granted');
  return permission;
}

export function disableSystemNotifications(): void {
  storage.write(NOTIFY_KEY, false);
}

export class ReminderEngine {
  private fired: Set<string>;

  constructor(
    private readonly ctx: AppContext,
    /** Tune a channel from the reminder ("Assistir"). */
    private readonly watch: (channelId: string) => void,
  ) {
    this.fired = new Set(firedKeys(storage.read<unknown>(FIRED_KEY, [])));
    window.setInterval(() => {
      if (document.hidden) this.check(ctx.now());
    }, HIDDEN_CHECK_MS);
    // A reminder notification shown by the service worker was clicked and this tab got the focus: tune it.
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (e: MessageEvent<unknown>) => {
        const data = e.data as { type?: unknown; tag?: unknown } | null;
        if (!data || data.type !== SW_CLICK || typeof data.tag !== 'string' || !data.tag.startsWith(TAG_PREFIX)) return;
        const r = parseReminder(data.tag.slice(TAG_PREFIX.length));
        const channel = r ? ctx.grade.channel(r.channelId) : undefined;
        if (channel && ctx.canTune(channel)) this.watch(channel.id);
      });
    }
  }

  /** Fires due reminders and cleans up the list. Cheap when there are no reminders. */
  check(now: number): void {
    const { ctx } = this;
    if (!ctx.grade.loaded) return;
    const list = ctx.store.get().reminders;
    if (!list.length && !this.fired.size) return;

    // Another window of the app (/ and /kids/ share this storage) may have fired some already: never alert twice.
    const stored = firedKeys(storage.read<unknown>(FIRED_KEY, []));
    for (const key of stored) this.fired.add(key);

    let firedChanged = false;
    for (const r of dueReminders(list, now, this.fired)) {
      const channel = ctx.grade.channel(r.channelId);
      // Kids mode: a grown-up channel's reminder stays silent and pending (no toast, no notification).
      const target = !channel ? 'missing' : ctx.canTune(channel) ? 'ok' : 'blocked';
      const alert = reminderAlert(target, document.hidden, systemNotificationsOn());
      if (alert === 'wait') continue;
      // Claim it before alerting, so a window checking right after this one sees it as fired.
      this.fired.add(r.key);
      storage.write(FIRED_KEY, [...this.fired]);
      firedChanged = true;
      if (!channel) continue;
      if (alert === 'notify') this.notify(channel, r, now);
      else if (alert === 'toast') this.toast(channel, r, now);
    }

    // Over, fired-and-started, malformed, or of a channel that no longer exists (deleted user channel).
    const kept = pruneReminders(list, now, this.fired).filter((key) => {
      const r = parseReminder(key);
      return !!r && !!ctx.grade.channel(r.channelId);
    });
    if (kept.length !== list.length) ctx.store.set({ reminders: kept });
    const fired = pruneFired(this.fired, kept);
    if (firedChanged || fired.length !== this.fired.size || fired.length !== stored.length) {
      this.fired = new Set(fired);
      storage.write(FIRED_KEY, fired);
    }
  }

  private message(channel: Channel, r: Reminder, now: number): string {
    const airing = airingAtTime(channel, this.ctx.grade.programs(), r.start);
    const title = airing ? L.programTitle(airing) : L.channelName(channel);
    const where = L.channelLine(channel);
    return now < r.start ? t('guide.reminder.soon', title, where) : t('guide.reminder.started', title, where);
  }

  private toast(channel: Channel, r: Reminder, now: number): void {
    toast(this.message(channel, r, now), {
      icon: 'bell',
      duration: 15_000,
      action: this.ctx.canTune(channel) ? { label: t('guide.reminder.watch'), run: () => this.watch(channel.id) } : undefined,
    });
  }

  private notify(channel: Channel, r: Reminder, now: number): void {
    // This entry (/ or /kids/) tuned to the channel: opened by public/sw.js when no ChiquinhaTV tab is open.
    const url = new URL(location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('canal', String(channel.number));
    const options: NotificationOptions = {
      body: this.message(channel, r, now),
      tag: `${TAG_PREFIX}${r.key}`,
      icon: appUrl('icons/icon-192.png'),
      lang: locale(),
      data: { url: url.href },
    };
    try {
      const n = new Notification(t('app.name'), options);
      n.onclick = () => {
        window.focus();
        if (this.ctx.canTune(channel)) this.watch(channel.id);
        n.close();
      };
    } catch {
      // Android Chrome only allows notifications through a service worker registration.
      void navigator.serviceWorker
        ?.getRegistration()
        .then((reg) => reg?.showNotification(t('app.name'), options))
        .catch(() => {});
    }
  }
}
