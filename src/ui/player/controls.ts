/**
 * Control factories of the now panel and the fullscreen bar. Each control is created once and keeps itself
 * up to date (store selections, status changes), so the panel never rebuilds DOM while the TV is on.
 *
 * Kids mode hides adult-only controls with CSS (`[data-adult]` under `html.kids`), so switching modes is instant.
 */
import type { AppContext } from '../../app/context';
import type { AppEvents } from '../../state/events';
import { locale, onLangChange, t } from '../../i18n';
import { formatClock } from '../../core/time';
import { h, setAttr, setText } from '../dom';
import { icon, setIcon } from '../icons';
import {
  goLive,
  resync,
  shareChannel,
  showGuide,
  toggleFavorite,
  toggleMute,
  togglePause,
  tunedChannel,
  unmute,
} from './actions';
import type { FullscreenController } from './fullscreen';
import { minutesUntil } from './links';
import { openReportSheet } from './report';
import { offersGoLive, offersUnmute, pauseIntent, soundIsOff, type PauseIntent } from './state';
import type { StatusSource } from './status';
import { iconButton, i18nText, labeledButton, setHidden } from './widgets';
import './strings';

export interface PanelDeps {
  ctx: AppContext;
  status: StatusSource;
  fs: FullscreenController;
  stage: HTMLElement;
  panel: HTMLElement;
}

export interface Ticking<E extends HTMLElement = HTMLElement> {
  el: E;
  tick(now: number): void;
}

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled])';

/** Mark a control as hidden in kids mode. */
function adultOnly<E extends HTMLElement>(el: E): E {
  el.dataset.adult = '';
  return el;
}

/** A control that is rendered (not hidden by an attribute, a layout class or a kids-mode rule). */
const isShown = (el: HTMLElement | null | undefined): el is HTMLElement =>
  !!el?.isConnected && el.offsetParent !== null;

/**
 * Show/hide a contextual button. If it had the focus, hand it on so keyboard and remote users are not dropped on
 * <body> (e.g. after pressing "Ativar som", which then disappears): to `partner` when it is shown (the control that
 * takes this one's place, e.g. Pause ↔ "Voltar ao vivo"), else to the first visible control of `scope`. The hand-off
 * waits for a microtask, so every control has reacted to the same status change before one is picked.
 */
function toggleKeepingFocus(
  el: HTMLElement,
  hidden: boolean,
  scope: HTMLElement,
  partner?: () => HTMLElement | null,
): void {
  if (el.hidden === hidden) return;
  const hadFocus = hidden && el.contains(document.activeElement);
  setHidden(el, hidden);
  if (!hadFocus) return;
  queueMicrotask(() => {
    if (
      document.activeElement &&
      document.activeElement !== document.body &&
      !el.contains(document.activeElement)
    )
      return; // someone else already placed the focus
    const preferred = partner?.();
    const next = isShown(preferred)
      ? preferred
      : [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].find((c) => c !== el && isShown(c));
    next?.focus({ preventScroll: true });
  });
}

// ---------------------------------------------------------------------------------------------- contextual

/**
 * "Voltar ao vivo": only while the viewer paused. `partner`: the control that takes its place when it goes away
 * (the Pause button), so the focus follows.
 */
export function goLiveButton(
  d: PanelDeps,
  variant: 'strip' | 'callout',
  partner?: () => HTMLElement | null,
): HTMLButtonElement {
  const btn = labeledButton({
    className: `btn btn--primary now-panel__golive${variant === 'strip' ? ' btn--sm' : ''}`,
    iconName: 'radio',
    labelKey: 'player.goLive',
    shortKey: variant === 'strip' ? 'player.goLive.short' : undefined,
    onClick: () => goLive(d.ctx),
  });
  const update = () => toggleKeepingFocus(btn, !offersGoLive(d.status.get()), d.panel, partner);
  btn.hidden = true;
  d.status.subscribe(update);
  update();
  return btn;
}

/**
 * Pause / Continue, outside the player: the viewer can always pause, and continuing rejoins the schedule live.
 * Never adult-only (kids can pause too).
 * - 'media': in the panel's media row, one button that swaps between Pause and "Continuar ao vivo";
 * - 'compact': in the fullscreen bar (and strips with room), Pause only: after a pause the strip's "Voltar ao vivo"
 *   button takes its place, and `partner` (that button) receives the focus.
 */
export function pauseButton(
  d: PanelDeps,
  variant: 'media' | 'compact',
  partner?: () => HTMLElement | null,
): HTMLButtonElement {
  const btn = iconButton(
    'pause',
    'player.pause',
    () => togglePause(d.ctx),
    `icon-btn now-panel__icon now-panel__pause${variant === 'compact' ? ' now-panel__pause--compact' : ''}`,
  );
  let shown: PauseIntent = 'pause';
  const update = () => {
    const intent = pauseIntent(d.status.get(), d.status.hasPlayer());
    toggleKeepingFocus(btn, variant === 'media' ? intent === null : intent !== 'pause', d.panel, partner);
    if (!intent || intent === shown) return;
    shown = intent;
    const key = intent === 'pause' ? 'player.pause' : 'player.resume';
    setIcon(btn, intent === 'pause' ? 'pause' : 'play');
    for (const attr of ['aria-label', 'title']) {
      setAttr(btn, attr, t(key));
      setAttr(btn, `data-i18n-${attr}`, key);
    }
  };
  btn.hidden = true;
  d.status.subscribe(update);
  update();
  return btn;
}

/** "Ativar som": while the sound is off (muted or no gesture yet) and the TV is on. */
export function unmuteButton(d: PanelDeps, variant: 'strip' | 'big'): HTMLButtonElement {
  const btn = labeledButton({
    className:
      variant === 'big'
        ? 'btn btn--primary btn--lg btn--block now-panel__unmute'
        : 'btn btn--primary btn--sm now-panel__unmute now-panel__unmute--strip',
    iconName: 'volume',
    labelKey: 'player.unmute',
    shortKey: variant === 'strip' ? 'player.unmute.short' : undefined,
    onClick: () => unmute(d.ctx),
  });
  const update = () => toggleKeepingFocus(btn, !offersUnmute(d.status.get(), d.ctx.store.get()), d.panel);
  btn.hidden = true;
  d.status.subscribe(update);
  d.ctx.store.select((s) => s.muted, update);
  d.ctx.store.select((s) => s.hadGesture, update);
  update();
  return btn;
}

// ---------------------------------------------------------------------------------------------- sound

export function muteToggle(d: PanelDeps): HTMLButtonElement {
  const btn = iconButton('volume', 'player.mute', () => toggleMute(d.ctx), 'icon-btn now-panel__icon');
  const update = () => {
    const off = soundIsOff(d.ctx.store.get());
    setAttr(btn, 'aria-pressed', String(off));
    setIcon(btn, off ? 'volumeOff' : 'volume');
  };
  d.ctx.store.select((s) => soundIsOff(s), update);
  update();
  return btn;
}

/** Volume 0–100. Shows 0 while the sound is off; dragging it turns the sound on. */
export function volumeSlider(d: PanelDeps): HTMLInputElement {
  const { store } = d.ctx;
  const input = h('input', {
    class: 'now-panel__volume',
    type: 'range',
    min: '0',
    max: '100',
    step: '5',
    attrs: { 'aria-label': t('player.volume'), 'data-i18n-aria-label': 'player.volume' },
  });
  input.addEventListener('input', () => {
    const volume = Number(input.value);
    store.set(volume === 0 ? { volume: 0, muted: true } : { volume, muted: false, hadGesture: true });
  });
  const update = () => {
    const s = store.get();
    const value = soundIsOff(s) ? 0 : s.volume;
    if (input.valueAsNumber !== value) input.value = String(value);
    input.style.setProperty('--val', `${value}%`);
    setAttr(input, 'aria-valuetext', t('player.volume.value', value));
  };
  store.select((s) => `${s.volume}|${soundIsOff(s)}`, update);
  onLangChange(update);
  update();
  return adultOnly(input);
}

export function captionsToggle(d: PanelDeps): HTMLButtonElement {
  const { store } = d.ctx;
  const btn = iconButton(
    'cc',
    'player.cc',
    () => store.set({ captions: !store.get().captions }),
    'icon-btn now-panel__icon',
  );
  const update = () => setAttr(btn, 'aria-pressed', String(store.get().captions));
  store.select((s) => s.captions, update);
  update();
  return adultOnly(btn);
}

/**
 * Caption language: the video's tracks, or YouTube's automatic translation into the language chosen in "Traduzir
 * para" (Portuguese by default). Shown only while captions are on and the player lists the tracks. Adults only.
 */
export function captionsLanguageRow(d: PanelDeps): HTMLElement {
  const { store, bus } = d.ctx;
  const trackSelect = h('select', { class: 'now-panel__select' }) as HTMLSelectElement;
  const toSelect = h('select', { class: 'now-panel__select' }) as HTMLSelectElement;
  const trackField = h('label', { class: 'now-panel__field' }, i18nText('player.ccLang'), trackSelect);
  const toField = h('label', { class: 'now-panel__field' }, i18nText('player.ccLang.to'), toSelect);
  const row = h('div', { class: 'now-panel__row now-panel__row--cc' }, trackField, toField);
  let info: AppEvents['player:captions']['info'] = null;

  const option = (value: string, label: string, selected: boolean) => {
    const o = h('option', { text: label }) as HTMLOptionElement;
    o.value = value;
    o.selected = selected;
    return o;
  };
  const render = () => {
    const s = store.get();
    const show = s.captions && !!info?.tracks.length;
    setHidden(row, !show);
    if (!show || !info) return;
    const translated = info.active?.translateTo ?? null;
    const known = info.tracks.some((tr) => tr.code === s.captionLang);
    const pref = s.captionLang === 'translate' || s.captionLang === 'auto' || known ? s.captionLang : 'auto';
    trackSelect.replaceChildren(
      option('auto', t('player.ccLang.auto'), pref === 'auto'),
      ...info.tracks.map((tr) =>
        option(tr.code, tr.asr ? t('player.ccLang.asr', tr.name) : tr.name, pref === tr.code),
      ),
      ...(info.languages.length
        ? [option('translate', t('player.ccLang.translate'), pref === 'translate')]
        : []),
    );
    setHidden(toField, !info.languages.length || (pref !== 'translate' && pref !== 'auto'));
    const languages = [...info.languages].sort((a, b) => a.name.localeCompare(b.name, locale()));
    const current =
      languages.find((l) => l.code === (translated ?? s.captionTranslateTo)) ??
      languages.find((l) => l.code.split('-')[0] === s.captionTranslateTo.split('-')[0]);
    toSelect.replaceChildren(...languages.map((l) => option(l.code, l.name, l === current)));
  };
  trackSelect.addEventListener('change', () => store.set({ captionLang: trackSelect.value }));
  toSelect.addEventListener('change', () => store.set({ captionTranslateTo: toSelect.value }));
  bus.on('player:captions', (e) => {
    info = e.info;
    render();
  });
  store.select((s) => `${s.captions}|${s.captionLang}|${s.captionTranslateTo}`, render);
  onLangChange(render);
  render();
  return adultOnly(row);
}

// ---------------------------------------------------------------------------------------------- screen

export function fullscreenButton(d: PanelDeps): HTMLButtonElement {
  return adultOnly(
    iconButton('fullscreen', 'player.fullscreen', () => d.fs.enter(), 'icon-btn now-panel__icon'),
  );
}

export function exitFullscreenButton(d: PanelDeps): HTMLButtonElement {
  return iconButton(
    'fullscreenExit',
    'player.fullscreen.exit',
    () => d.fs.exit(),
    'icon-btn now-panel__icon now-panel__bar-only',
  );
}

/** Current time, shown in the fullscreen bar (the tooltip says what it is). */
export function clockLabel(): Ticking<HTMLElement> {
  const el = h('span', {
    class: 'now-panel__clock now-panel__bar-only',
    attrs: { title: t('player.clock'), 'data-i18n-title': 'player.clock' },
  });
  return {
    el,
    tick(now) {
      setText(el, formatClock(now, locale()));
    },
  };
}

// ---------------------------------------------------------------------------------------------- channels

/** CH− / CH+: icon-only in the compact strip, labelled in the full panel. */
export function channelButton(d: PanelDeps, delta: 1 | -1, variant: 'icon' | 'label'): HTMLButtonElement {
  const iconName = delta < 0 ? 'chevronLeft' : 'chevronRight';
  const nameKey = delta < 0 ? 'player.chDown' : 'player.chUp';
  if (variant === 'icon')
    return iconButton(iconName, nameKey, () => d.ctx.zap(delta), 'icon-btn now-panel__icon now-panel__ch');
  const btn = labeledButton({
    className: 'btn btn--ghost now-panel__ch-btn',
    labelKey: delta < 0 ? 'player.chDown.short' : 'player.chUp.short',
    hintKey: nameKey,
    onClick: () => d.ctx.zap(delta),
  });
  if (delta < 0) btn.prepend(icon(iconName));
  else btn.append(icon(iconName));
  return btn;
}

export function randomButton(d: PanelDeps): HTMLButtonElement {
  return adultOnly(
    labeledButton({
      className: 'btn btn--ghost now-panel__ch-btn',
      iconName: 'shuffle',
      labelKey: 'player.random',
      hintKey: 'player.random.label',
      onClick: () => d.ctx.randomChannel(),
    }),
  );
}

export function guideButton(d: PanelDeps): HTMLButtonElement {
  const btn = labeledButton({
    className: 'btn btn--ghost now-panel__ch-btn',
    iconName: 'grid',
    labelKey: 'player.guide',
    hintKey: 'player.guide.label',
    onClick: () => showGuide(d.ctx, d.fs, d.stage, d.panel),
  });
  return adultOnly(btn);
}

export function favoriteButton(d: PanelDeps): HTMLButtonElement {
  const { ctx } = d;
  const btn = iconButton('star', 'player.fav', () => toggleFavorite(ctx), 'icon-btn now-panel__fav');
  const update = () => {
    const channel = tunedChannel(ctx);
    const on = !!channel && ctx.store.get().favorites.includes(channel.id);
    setAttr(btn, 'aria-pressed', String(on));
    setIcon(btn, on ? 'starFilled' : 'star');
    btn.disabled = !channel;
  };
  ctx.store.select((s) => `${s.channelId}|${s.favorites.join(',')}`, update);
  ctx.bus.on('slot:changed', update);
  update();
  return adultOnly(btn);
}

// ---------------------------------------------------------------------------------------------- tools

function toolButton(
  iconName: Parameters<typeof icon>[0],
  labelKey: string,
  hintKey: string,
  onClick: (btn: HTMLButtonElement) => void,
): HTMLButtonElement {
  const btn: HTMLButtonElement = h(
    'button',
    {
      class: 'now-panel__tool',
      type: 'button',
      attrs: { title: t(hintKey), 'data-i18n-title': hintKey },
      on: { click: () => onClick(btn) },
    },
    icon(iconName),
    i18nText(labelKey, 'now-panel__tool-label'),
  );
  return btn;
}

export function shareButton(d: PanelDeps): HTMLButtonElement {
  return adultOnly(toolButton('share', 'player.share', 'player.share', () => void shareChannel(d.ctx)));
}

export function reportButton(d: PanelDeps): HTMLButtonElement {
  return adultOnly(toolButton('flag', 'player.report', 'player.report.label', () => openReportSheet(d.ctx)));
}

export function resyncButton(d: PanelDeps): HTMLButtonElement {
  return adultOnly(
    toolButton('refresh', 'player.resync', 'player.resync.label', (btn) => {
      btn.disabled = true;
      btn.classList.add('is-busy');
      void resync(d.ctx).finally(() => {
        btn.disabled = false;
        btn.classList.remove('is-busy');
      });
    }),
  );
}

/** Sleep timer: opens the menu (`ui:open sleep`); while active its label counts the minutes down. */
export function sleepButton(d: PanelDeps): Ticking<HTMLButtonElement> {
  const { ctx } = d;
  const label = h('span', { class: 'now-panel__tool-label' });
  const btn = adultOnly(
    h(
      'button',
      {
        class: 'now-panel__tool',
        type: 'button',
        on: { click: () => ctx.bus.emit('ui:open', { sheet: 'sleep' }) },
      },
      icon('moonStars'),
      label,
    ),
  );
  let last = '';
  const render = (now: number) => {
    const at = ctx.store.get().sleepAt;
    const minutes = at === null ? null : minutesUntil(at, now);
    const key = `${minutes}|${locale()}`;
    if (key === last) return;
    last = key;
    setText(label, minutes === null ? t('player.sleep') : t('player.sleep.minutes', minutes));
    const name =
      minutes === null
        ? t('player.sleep.label')
        : `${t('player.sleep.label')}: ${t('player.sleep.remaining', minutes)}`;
    setAttr(btn, 'aria-label', name);
    setAttr(btn, 'title', name);
    btn.classList.toggle('is-active', minutes !== null);
  };
  ctx.store.select(
    (s) => s.sleepAt,
    () => render(ctx.now()),
  );
  onLangChange(() => render(ctx.now()));
  render(ctx.now());
  return { el: btn, tick: render };
}
