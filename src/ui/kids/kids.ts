/**
 * Kids mode — calm, predictable and parent-controlled TV for children 2–8 (including autistic children).
 *
 * Mounted BEFORE the grade loads (main.ts), so `?modo=kids` / the `/kids/` entry switch the store to kids mode
 * before the first channel is chosen. Responsibilities:
 *
 * - entering: URL (locked, `kidsFromUrl`) or a plain `store.set({ kids: true })` from the header;
 * - leaving: always behind the parental gate. Anyone may call `store.set({ kids: false })`: it is reverted and the
 *   gate opens; on success kids mode ends and `?modo=kids` / `/kids/` is removed from the address bar;
 * - only kids channels: when kids mode starts on a non-kids channel, tune the default kids channel;
 * - bedtime (wind-down channel → TV off → wake), daily screen-time limit and "tap between programs", all through
 *   `ctx.player.powerOff(reason)` / `powerOn()` — the player module renders the off screens. They run on the kids
 *   clock (kidsClock.ts: real time in the zone the grown-up saved; no `?t=`, no device clock or zone changes) and
 *   follow the other windows of the app (shared counter, pause and gate lockout in localStorage);
 * - the "Agora → Depois" strip under the stage, and the parent sheets (`ui:open` 'parental' / 'kids-settings').
 *
 * Nothing is collected: every setting and counter stays in this browser's localStorage.
 */
import './strings';
import './kids.css';

import { defaultChannelId, type AppContext } from '../../app/context';
import { appRoot, isKidsEntry } from '../../app/paths';
import { CONFIG } from '../../config';
import { formatClock, localTimeZone } from '../../core/time';
import { isKidsChannel } from '../../data/grade';
import { locale, onLangChange, t } from '../../i18n';
import type { PlayerStatus } from '../../state/events';
import { toast } from '../overlay';
import type { KidsApi } from './api';
import { BedtimeController } from './bedtime';
import { openGate, type GateFlow } from './gate';
import { isTimeZone, kidsNow } from './kidsClock';
import { showParentMenu } from './parentMenu';
import { desiredOffReason, isProgramChange, powerAction, type AiringRef } from './powerLogic';
import { ScreenTimeController } from './screenTime';
import { showKidsSettings } from './settingsSheet';
import { KidsStrip } from './strip';

/** Player states in which the child is actually watching (a program change then asks for a tap). */
const ENGAGED: ReadonlySet<PlayerStatus> = new Set(['playing', 'paused', 'tuning', 'intermission', 'standby']);

/** `?modo=kids` or the `/kids/` entry page. */
function kidsRequestedByUrl(): boolean {
  try {
    return new URLSearchParams(location.search).get('modo') === 'kids' || isKidsEntry();
  } catch {
    return false;
  }
}

/** Drop `?modo=kids` and leave the `/kids/` directory, without reloading. */
function cleanKidsUrl(): void {
  try {
    const url = new URL(location.href);
    let changed = false;
    if (url.searchParams.get('modo') === 'kids') {
      url.searchParams.delete('modo');
      changed = true;
    }
    if (isKidsEntry(url.href)) {
      url.pathname = new URL(appRoot(url.href)).pathname;
      changed = true;
    }
    if (changed) history.replaceState(history.state, '', url);
  } catch {}
}

export function mountKids(ctx: AppContext): void {
  const { store, bus, player } = ctx;

  // Before anything subscribes: the URL locks kids mode on.
  if (kidsRequestedByUrl()) store.set({ kids: true, kidsFromUrl: true });

  // Bedtime and the daily limit follow the zone they were set up in (kidsClock.ts). Settings saved before that zone
  // was kept with them take the device's zone now, once; saving the kids settings updates it.
  const initial = store.get();
  if ((initial.bedtime.enabled || initial.kidsSettings.dailyLimitMin > 0) && !isTimeZone(initial.kidsSettings.timeZone)) {
    store.set({ kidsSettings: { ...initial.kidsSettings, timeZone: localTimeZone() } });
  }

  const bedtime = new BedtimeController(ctx);
  const screenTime = new ScreenTimeController(ctx);
  const strip = new KidsStrip(ctx, bedtime);

  // ---------------------------------------------------------------------------
  // Power: bedtime and daily limit
  // ---------------------------------------------------------------------------
  let enforcing = false;
  /** Make the power switch match the rules right now (idempotent; safe to call often). */
  const enforce = (): void => {
    if (enforcing) return;
    enforcing = true;
    try {
      const now = kidsNow(ctx);
      const s = store.get();
      const desired = desiredOffReason({
        kids: s.kids,
        bedtimeOff: bedtime.status(now).effective === 'off',
        overLimit: s.kids && screenTime.overLimit(now),
      });
      switch (powerAction(player.isPoweredOn, player.offReason, desired)) {
        case 'off':
          if (desired) player.powerOff(desired);
          break;
        case 'wake':
          player.powerOn();
          break;
        case 'switch':
          // Already off for another reason: the engine swaps the reason (and the off screen) without waking up.
          if (desired) player.powerOff(desired);
          break;
        case 'none':
          break;
      }
    } finally {
      enforcing = false;
    }
    strip.update();
  };

  // ---------------------------------------------------------------------------
  // Entering and leaving
  // ---------------------------------------------------------------------------
  /** Kids mode allows kids channels only: move away from anything else once the grade is known. */
  const ensureKidsChannel = (): void => {
    const s = store.get();
    if (!s.kids || !ctx.grade.loaded) return;
    const current = s.channelId ? ctx.grade.channel(s.channelId) : undefined;
    if (current && isKidsChannel(current)) return;
    const target = ctx.grade.channel(CONFIG.defaultKidsChannel) ?? ctx.grade.channels().find(isKidsChannel);
    if (target && isKidsChannel(target)) ctx.tune(target.id);
    // No kids channel at all: tune nothing rather than keep playing a grown-up channel.
    else if (s.channelId) store.set({ channelId: null, previousChannelId: s.channelId });
  };

  let allowExit = false;

  const exit = (): void => {
    allowExit = true;
    try {
      store.set({ kids: false, kidsFromUrl: false });
    } finally {
      allowExit = false;
    }
    cleanKidsUrl();
    // A grown-up channel may be tuned again; if kids mode had nothing to tune, pick the default one.
    if (!store.get().channelId) {
      const id = defaultChannelId(ctx);
      if (id) store.set({ channelId: id });
    }
    // Bedtime/limit were woken by enforce(); a pending "tap to continue" is released here.
    if (!player.isPoweredOn && player.offReason === 'hold') player.powerOn();
    player.goLive();
    toast(t('kids.toast.exited'), { icon: 'unlock' });
  };

  const enter = (): void => {
    store.set({ kids: true });
    toast(t('kids.toast.entered'), { icon: 'smile' });
  };

  const powerOnNow = (): void => {
    const now = kidsNow(ctx);
    let message: string | null = null;
    if (bedtime.status(now).effective === 'off') {
      const until = bedtime.pause(now);
      message = t('kids.toast.bedtimePaused', formatClock(until, locale()));
    }
    if (store.get().kids && screenTime.overLimit(now)) {
      screenTime.grant(now);
      message = message ?? t('kids.toast.bonus');
    }
    if (!player.isPoweredOn) player.powerOn();
    player.goLive();
    if (message) toast(message, { icon: 'check' });
    strip.update();
  };

  const api: KidsApi = { ctx, bedtime, screenTime, enforce, exit, enter, powerOnNow };

  /** Open the gate, then run `then` inside the same sheet. */
  const withGate = (then: (flow: GateFlow) => void) => openGate(ctx, then);

  /** Last airing seen on the tuned channel (for "tap between programs"). */
  let lastAiring: AiringRef | null = null;

  store.select(
    (s) => s.kids,
    (on, prev) => {
      if (!on && prev && !allowExit) {
        // Leaving kids mode is a grown-up decision: undo, then ask.
        store.set({ kids: true });
        withGate((flow) => {
          flow.close();
          exit();
        });
        return;
      }
      if (on) {
        ensureKidsChannel();
      } else if (store.get().kidsFromUrl) {
        store.set({ kidsFromUrl: false });
        cleanKidsUrl();
      }
      lastAiring = null;
      enforce();
    },
  );

  // ---------------------------------------------------------------------------
  // Clock, player and data events
  // ---------------------------------------------------------------------------
  bus.on('tick', () => {
    // The kids clock, not the tick's schedule time (which `?t=` may shift outside kids mode).
    const now = kidsNow(ctx);
    screenTime.tick(now);
    // Channel effects first (wake → back to the morning channel), then power (wake → load that channel).
    bedtime.update(now);
    enforce();
  });

  // Somebody turned the TV on (sleep-timer screen, "tap to continue"…): re-check right after, in the same task, so
  // a bedtime or an exhausted limit wins before anything is painted.
  bus.on('player:power', ({ on }) => {
    if (on) queueMicrotask(enforce);
    else strip.update();
  });

  // Tap between programs: when a new airing starts on the tuned channel, wait for the child's tap.
  bus.on('slot:changed', ({ slot }) => {
    const ref = slot ? { channelId: slot.channel.id, start: slot.airing.start } : null;
    const changed = isProgramChange(lastAiring, ref);
    lastAiring = ref;
    const s = store.get();
    if (changed && s.kids && s.kidsSettings.tapBetweenPrograms && player.isPoweredOn && ENGAGED.has(player.playerStatus)) {
      player.powerOff('hold');
    }
    strip.update();
  });

  bus.on('player:status', () => strip.update());
  bus.on('grade:changed', () => {
    ensureKidsChannel();
    strip.update();
  });
  store.select((s) => s.bedtime, enforce);
  store.select((s) => s.kidsSettings, enforce);
  // Another window of the app saved the counter, paused or resumed bedtime: apply it now, not at the next tick.
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith('chiquinhatv:kids:')) enforce();
  });
  onLangChange(() => strip.relabel());

  // Parent sheets.
  bus.on('ui:open', ({ sheet }) => {
    if (sheet === 'parental') withGate((flow) => showParentMenu(api, flow));
    else if (sheet === 'kids-settings') withGate((flow) => showKidsSettings(api, flow, { onDone: () => flow.close() }));
  });

  // ---------------------------------------------------------------------------
  // Mount
  // ---------------------------------------------------------------------------
  const stage = document.getElementById('stage');
  if (stage) stage.after(strip.el);
  else document.getElementById('main')?.append(strip.el);

  // Opening the app inside the bedtime window (or past today's limit) turns the TV off before the player loads.
  // A microtask runs after every module is mounted (they all subscribe synchronously) and before the grade arrives.
  queueMicrotask(enforce);
}
