/**
 * First-visit hint chip: "Dica: ↑ ↓ trocam de canal · G abre a grade · ? mostra os atalhos" (keys handled by
 * ../tv/tv.ts; the full list is the `?` sheet, ../tv/shortcuts.ts).
 *
 * It is a sibling right after #stage: below the player, never inside or over it — so it is not part of the
 * squeeze-back full screen nor of the sticky phone player either. The rules are in hintLogic.ts: computers only (fine
 * pointer), never in kids or TV mode, after the first-run consent, on the first visits; the first channel change or
 * its close button ends it for good ('chiquinhatv:hint:v1'). It is plain text that appears with the page: not a live
 * region, and it never takes the focus.
 */
import type { AppContext } from '../../app/context';
import { onLangChange, t } from '../../i18n';
import { storage } from '../../state/store';
import { h } from '../dom';
import { icon } from '../icons';
import {
  countVisit,
  finishHint,
  HINT_KEY,
  hintAllowedThisVisit,
  hintSuits,
  sanitizeHintRecord,
} from './hintLogic';
import { fillTemplate } from './widgets';
import './strings';

const FINE_POINTER = '(pointer: fine)';

/** One key cap; `spoken` replaces a glyph that screen readers would not name well (↑ ↓). */
function keyCap(label: string, spoken?: string): HTMLElement {
  const kbd = h('kbd', { class: 'kbd player-hint__key' });
  if (spoken) {
    kbd.append(
      h('span', { text: label, attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'visually-hidden', text: spoken }),
    );
  } else {
    kbd.append(label);
  }
  return kbd;
}

export function mountHint(ctx: AppContext, stage: HTMLElement): void {
  let record = sanitizeHintRecord(storage.read<unknown>(HINT_KEY, null));
  // Decided once per page load: counting this visit must not hide a hint that is already on screen.
  if (!hintAllowedThisVisit(record)) return;

  const { store, bus } = ctx;
  const fine = typeof matchMedia === 'function' ? matchMedia(FINE_POINTER) : null;
  const stops: (() => unknown)[] = [];
  let counted = false;
  let finished = false;

  const text = h('p', { class: 'player-hint__text' });
  const close = h(
    'button',
    { class: 'icon-btn icon-btn--sm player-hint__close', type: 'button', on: { click: () => finish() } },
    icon('close'),
  );
  const el = h(
    'div',
    { class: 'player-hint', hidden: true, attrs: { role: 'note' } },
    h('span', { class: 'player-hint__icon', attrs: { 'aria-hidden': 'true' } }, icon('keyboard')),
    text,
    close,
  );

  function render(): void {
    const item = (template: string, keys: Record<string, HTMLElement>) =>
      h('span', { class: 'player-hint__item' }, fillTemplate(template, keys));
    const sep = () => h('span', { class: 'player-hint__sep', attrs: { 'aria-hidden': 'true' }, text: '·' });
    text.replaceChildren(
      h('strong', { class: 'player-hint__lead', text: t('player.hint.lead') }),
      item(t('player.hint.zap'), {
        up: keyCap('↑', t('player.hint.up')),
        down: keyCap('↓', t('player.hint.down')),
      }),
      sep(),
      item(t('player.hint.guide'), { key: keyCap('G') }),
      sep(),
      item(t('player.hint.help'), { key: keyCap('?') }),
    );
    el.setAttribute('aria-label', t('player.hint.label'));
    close.setAttribute('aria-label', t('player.hint.close'));
    close.title = t('player.hint.close');
  }

  function update(): void {
    if (finished) return;
    const s = store.get();
    const show = hintSuits({
      finePointer: !!fine?.matches,
      kids: s.kids,
      tvMode: s.tvMode,
      consented: s.consented,
    });
    el.hidden = !show;
    if (show && !counted) {
      counted = true;
      record = countVisit(record);
      storage.write(HINT_KEY, record);
    }
  }

  /** Closed, or the viewer changed channel: gone for good. */
  function finish(): void {
    if (finished) return;
    finished = true;
    record = finishHint(record);
    storage.write(HINT_KEY, record);
    for (const stop of stops) stop();
    const hadFocus = el.contains(document.activeElement);
    el.remove();
    // Closed from the keyboard: keep the focus in the player area (where ↑ ↓ zap) instead of dropping it on <body>.
    if (hadFocus) document.getElementById('screen')?.focus({ preventScroll: true });
  }

  // The boot tunes a first channel (saved, from the URL or the default) before the first tick: that one is not the
  // viewer's doing. Any channel change after it is, and makes the hint pointless (only while it is on screen).
  let armed = false;
  const stopTick = bus.on('tick', () => {
    armed = true;
    stopTick();
  });
  stops.push(stopTick);
  stops.push(
    store.select(
      (s) => s.channelId,
      () => {
        if (armed && !el.hidden) finish();
      },
    ),
  );
  stops.push(store.select((s) => [s.kids, s.tvMode, s.consented], update));
  if (fine) {
    fine.addEventListener('change', update);
    stops.push(() => fine.removeEventListener('change', update));
  }
  stops.push(onLangChange(render));

  render();
  stage.after(el);
  // After every module is mounted (TV detection, ?modo=kids…), so a visit is not counted for a flash of the hint.
  queueMicrotask(update);
}
