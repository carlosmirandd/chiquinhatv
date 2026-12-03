/**
 * Sleep timer: the menu (opened by `ui:open {sheet: 'sleep'}`) and its enforcement.
 *
 * `store.sleepAt` holds the instant (corrected clock) when the TV turns off. Over the last 20 seconds the volume
 * fades out, then the engine powers off with reason 'sleep' and the volume is put back, so the next "Ligar a TV"
 * starts at the viewer's usual level. If the page is closed in the middle of a fade, the saved level is restored
 * on the next visit (the volume is persisted, the timer is not).
 */
import type { AppContext } from '../../app/context';
import { formatClock } from '../../core/time';
import { locale, t } from '../../i18n';
import { storage } from '../../state/store';
import { h } from '../dom';
import { openSheet, toast, type SheetHandle } from '../overlay';
import { minutesUntil } from './links';
import { SLEEP_CHOICES, SLEEP_FADE_MS, sleepFadeFactor } from './state';
import './strings';

const FADE_KEY = 'chiquinhatv:player:sleep-fade';
const FADE_STEP_MS = 250;

export function mountSleepTimer(ctx: AppContext): void {
  const { store, bus } = ctx;
  let sheet: SheetHandle | null = null;
  let fade: { from: number; at: number; timer: ReturnType<typeof setInterval> } | null = null;

  // A fade interrupted by a reload: give the viewer their volume back.
  const interrupted = storage.read<number | null>(FADE_KEY, null);
  if (typeof interrupted === 'number' && interrupted >= 0 && interrupted <= 100)
    store.set({ volume: interrupted });
  storage.remove(FADE_KEY);

  // ------------------------------------------------------------------ enforcement

  function stopFade(restore: boolean): void {
    if (!fade) return;
    clearInterval(fade.timer);
    if (restore) store.set({ volume: fade.from });
    fade = null;
    storage.remove(FADE_KEY);
  }

  function finish(): void {
    const from = fade?.from;
    stopFade(false);
    if (ctx.player.isPoweredOn) ctx.player.powerOff('sleep');
    store.set(from === undefined ? { sleepAt: null } : { sleepAt: null, volume: from });
  }

  function step(): void {
    if (!fade) return;
    if (store.get().sleepAt !== fade.at) {
      // Timer cancelled or changed mid-fade.
      stopFade(true);
      return;
    }
    const now = ctx.now();
    if (now >= fade.at) {
      finish();
      return;
    }
    store.set({ volume: Math.round(fade.from * sleepFadeFactor(now, fade.at)) });
  }

  function check(now: number): void {
    const at = store.get().sleepAt;
    if (at === null) {
      stopFade(true);
      return;
    }
    if (!ctx.player.isPoweredOn) {
      // Already off for another reason (bedtime, limit…): nothing to fade; drop the timer once it is due.
      if (now >= at) store.set({ sleepAt: null });
      return;
    }
    if (now >= at) {
      finish();
      return;
    }
    if (!fade && now >= at - SLEEP_FADE_MS) {
      const from = store.get().volume;
      storage.write(FADE_KEY, from);
      fade = { from, at, timer: setInterval(step, FADE_STEP_MS) };
      step();
    }
  }

  bus.on('tick', ({ now }) => check(now));
  store.select(
    (s) => s.sleepAt,
    () => check(ctx.now()),
  );

  // ------------------------------------------------------------------ menu

  function choose(minutes: number): void {
    if (minutes === 0) {
      store.set({ sleepAt: null });
      toast(t('player.sleep.cleared'), { icon: 'check' });
    } else {
      const at = ctx.now() + minutes * 60_000;
      store.set({ sleepAt: at });
      toast(t('player.sleep.set', formatClock(at, locale())), { icon: 'check' });
    }
    sheet?.close();
  }

  function open(): void {
    if (sheet) return;
    const at = store.get().sleepAt;
    const now = ctx.now();
    const options = SLEEP_CHOICES.map((minutes) =>
      h(
        'button',
        {
          class: ['player-sleep__option', minutes === 0 && 'player-sleep__option--off'],
          type: 'button',
          attrs: { 'aria-pressed': String(minutes === 0 && at === null) },
          on: { click: () => choose(minutes) },
        },
        minutes === 0 ? t('player.sleep.none') : t('player.sleep.minutes', minutes),
      ),
    );
    const body: Node[] = [h('p', { class: 'muted', text: t('player.sleep.body') })];
    if (at !== null) {
      body.push(
        h('p', {
          class: 'player-sleep__status',
          text: t('player.sleep.active', formatClock(at, locale()), minutesUntil(at, now)),
        }),
      );
    }
    body.push(
      h(
        'div',
        { class: 'player-sleep__options', attrs: { role: 'group', 'aria-label': t('player.sleep.title') } },
        options,
      ),
    );
    sheet = openSheet({
      title: t('player.sleep.title'),
      className: 'player-sleep',
      body,
      onClose: () => (sheet = null),
    });
  }

  bus.on('ui:open', ({ sheet: name }) => {
    if (name === 'sleep') open();
  });
}
