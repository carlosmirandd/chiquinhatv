/**
 * App header: mascot + wordmark, the live clock, the main navigation and quick preferences.
 *
 * - Sticky and translucent (`.app-header` in base.css). Its real height, safe-area included, is published as
 *   `--header-h` on :root, so other modules can offset sticky elements and scroll targets.
 * - Wide screens: inline navigation + tools. Narrow screens: logo, clock and a menu button that opens a sheet.
 * - Kids mode: only the logo, the clock and a small lock button that opens the parents' gate.
 * - Updates in place: the clock re-renders once per minute (driven by the app tick), labels follow the language.
 * - Entering or leaving kids mode swaps the whole header. If that leaves keyboard focus nowhere (the control that
 *   was used is gone or hidden), focus goes to the matching control of the new header: "Sair" after entering,
 *   "Infantil" (or the menu button on narrow screens) after leaving.
 */
import './header.css';
import type { AppContext } from '../../app/context';
import { appUrl, isKidsEntry } from '../../app/paths';
import { formatClock } from '../../core/time';
import { applyI18n, locale, onLangChange, registerStrings, t } from '../../i18n';
import type { AppEvents } from '../../state/events';
import type { ThemePref } from '../../state/store';
import { h, prefersReducedMotion, replace, setAttr, setText } from '../dom';
import { icon, setIcon, type IconName } from '../icons';
import { hasOpenSheet, openSheet, type SheetHandle } from '../overlay';
import { i18nText, languageControl, rowIcon, themeControl } from '../settings/controls';
import { currentSection, hasUserChannels, minuteKey, nextTheme, THEME_ICON, type HeaderSection } from './logic';

registerStrings({
  pt: {
    'header.home': 'ChiquinhaTV, início',
    'header.nav': 'Navegação principal',
    'header.live': 'Ao vivo',
    'header.guide': 'Programação',
    'header.create': 'Criar canal',
    'header.mine': 'Meus canais',
    'header.kids': 'Infantil',
    'header.kidsHint': 'Entrar no modo infantil: só canais para crianças',
    'header.kidsBadge': 'Infantil',
    'header.exitKids': 'Sair',
    'header.exitKidsLabel': 'Sair do modo infantil (só para adultos)',
    'header.install': 'Instalar',
    'header.installLabel': 'Instalar o app',
    'header.settings': 'Configurações',
    'header.menu': 'Menu',
    'header.themeLabel': (current: string, next: string) => `Tema: ${current}. Mudar para ${next}`,
  },
  en: {
    'header.home': 'ChiquinhaTV, home',
    'header.nav': 'Main navigation',
    'header.live': 'Live',
    'header.guide': 'Guide',
    'header.create': 'Create channel',
    'header.mine': 'My channels',
    'header.kids': 'Kids',
    'header.kidsHint': 'Enter kids mode: kids channels only',
    'header.kidsBadge': 'Kids',
    'header.exitKids': 'Exit',
    'header.exitKidsLabel': 'Exit kids mode (grown-ups only)',
    'header.install': 'Install',
    'header.installLabel': 'Install the app',
    'header.settings': 'Settings',
    'header.menu': 'Menu',
    'header.themeLabel': (current: string, next: string) => `Theme: ${current}. Switch to ${next}`,
  },
});

type Installable = AppEvents['pwa:installable'];

/** Mutable bits shared by the views and the menu sheet. */
interface HeaderState {
  installable: Installable;
  section: HeaderSection;
  /** Last measured header height (px). */
  height: number;
}

/** One rendering of the header (regular or kids). */
interface HeaderView {
  el: HTMLElement;
  /** Re-read state (language, theme, user channels, install, current section) and update in place. */
  sync(): void;
  /** Update the clock; it only touches the DOM when the minute changes (or when forced). */
  clock(now: number, force?: boolean): void;
  /** Where keyboard focus goes after this view replaced the other one, if focus was left nowhere. */
  focusTarget(): HTMLElement | null;
}

/** Keyboard focus is nowhere useful: on the page itself, or on an element that was removed or hidden. */
function focusLost(): boolean {
  const a = document.activeElement;
  return !a || a === document.body || !a.isConnected || (a instanceof HTMLElement && a.getClientRects().length === 0);
}

/** The first of the candidates that is rendered (CSS hides some controls on narrow screens or in kids mode). */
function firstRendered(...candidates: (HTMLElement | null | undefined)[]): HTMLElement | null {
  return candidates.find((el): el is HTMLElement => !!el && el.isConnected && el.getClientRects().length > 0) ?? null;
}

export function mountHeader(root: HTMLElement, ctx: AppContext): void {
  const { store, bus } = ctx;
  const state: HeaderState = { installable: null, section: 'live', height: 64 };
  let view: HeaderView | null = null;

  root.classList.add('header');

  const render = () => {
    view = store.get().kids ? kidsView(ctx) : regularView(ctx, state);
    replace(root, view.el);
    view.sync();
    view.clock(ctx.now(), true);
  };

  store.select(
    (s) => s.kids,
    () => {
      render();
      // After every listener of the change ran (the kids strip hides, html.kids applies): if the control that was
      // used went away with the old header or got hidden, continue from the matching control of the new one.
      const current = view;
      queueMicrotask(() => {
        if (view !== current || hasOpenSheet() || !focusLost()) return;
        current?.focusTarget()?.focus({ preventScroll: true });
      });
    },
  );
  store.select((s) => s.theme, () => view?.sync());
  onLangChange(() => {
    applyI18n(root);
    view?.sync();
    view?.clock(ctx.now(), true);
  });
  bus.on('grade:changed', () => view?.sync());
  bus.on('pwa:installable', (payload) => {
    state.installable = payload;
    view?.sync();
  });
  bus.on('tick', ({ now }) => view?.clock(now));

  render();
  publishHeight(root, state);
  trackScroll(root, state, () => view?.sync());
}

// ---------------------------------------------------------------------------------------------------------------
// Views

function regularView(ctx: AppContext, state: HeaderState): HeaderView {
  const { store, bus } = ctx;
  const clock = createClock();

  const live = navButton('header.live', () => goLive(ctx), 'header__link--live');
  const guide = navButton('header.guide', () => showGuide(ctx));
  const builder = navButton('header.create', () => bus.emit('ui:open', { sheet: 'builder' }), 'header__link--builder', 'plus');
  const kids = navButton('header.kids', () => enterKids(ctx), 'header__link--kids', 'smile');
  kids.title = t('header.kidsHint');
  kids.dataset.i18nTitle = 'header.kidsHint';
  const builderText = builder.querySelector<HTMLElement>('[data-i18n]')!;

  const nav = h(
    'nav',
    { class: 'header__nav', attrs: { 'aria-label': t('header.nav'), 'data-i18n-aria-label': 'header.nav' } },
    h(
      'ul',
      { class: 'header__nav-list', attrs: { role: 'list' } },
      h('li', null, live),
      h('li', null, guide),
      h('li', { attrs: { 'data-kids-hide': '' } }, builder),
      h('li', null, kids),
    ),
  );

  const install = h(
    'button',
    {
      class: 'btn btn--sm btn--primary header__install',
      type: 'button',
      hidden: true,
      attrs: { title: t('header.installLabel'), 'data-i18n-title': 'header.installLabel' },
      on: { click: () => void state.installable?.install() },
    },
    icon('download'),
    i18nText('span', 'header.install', 'header__install-text'),
  );

  const lang = languageControl(store.get().lang, (value) => store.set({ lang: value }), 'header__lang');

  const theme = h(
    'button',
    { class: 'icon-btn header__theme', type: 'button', on: { click: () => store.set({ theme: nextTheme(store.get().theme) }) } },
    icon(THEME_ICON[store.get().theme]),
  );

  const settings = iconButton('settings', 'header.settings', () => bus.emit('ui:open', { sheet: 'settings' }), 'header__settings');
  settings.setAttribute('aria-haspopup', 'dialog');

  const menu: HTMLButtonElement = iconButton('menu', 'header.menu', () => openMenu(ctx, state, menu), 'header__menu-btn');
  menu.setAttribute('aria-haspopup', 'dialog');
  menu.setAttribute('aria-expanded', 'false');

  const el = h(
    'div',
    { class: 'header__inner' },
    brandLink(() => goLive(ctx)),
    nav,
    h('span', { class: 'header__spacer' }),
    clock.el,
    h('div', { class: 'header__tools' }, install, lang.el, theme, settings),
    menu,
  );

  return {
    el,
    clock: clock.update,
    focusTarget: () => firstRendered(kids, menu, el.querySelector<HTMLElement>('.header__brand')),
    sync() {
      const s = store.get();
      lang.set(s.lang);

      setIcon(theme, THEME_ICON[s.theme]);
      const themeLabel = t('header.themeLabel', themeName(s.theme), themeName(nextTheme(s.theme)));
      setAttr(theme, 'aria-label', themeLabel);
      theme.title = themeLabel;

      const mine = hasUserChannels(ctx.grade.channels());
      const key = mine ? 'header.mine' : 'header.create';
      builderText.dataset.i18n = key;
      setText(builderText, t(key));
      setIcon(builder, mine ? 'sparkles' : 'plus');

      install.hidden = !state.installable;

      setAttr(live, 'aria-current', state.section === 'live' ? 'location' : null);
      setAttr(guide, 'aria-current', state.section === 'guide' ? 'location' : null);
    },
  };
}

function kidsView(ctx: AppContext): HeaderView {
  const clock = createClock('header__clock--kids');
  const exit = h(
    'button',
    {
      class: 'btn btn--ghost header__exit',
      type: 'button',
      attrs: {
        'aria-label': t('header.exitKidsLabel'),
        'data-i18n-aria-label': 'header.exitKidsLabel',
        title: t('header.exitKidsLabel'),
        'data-i18n-title': 'header.exitKidsLabel',
        'aria-haspopup': 'dialog',
      },
      on: { click: () => ctx.bus.emit('ui:open', { sheet: 'parental' }) },
    },
    icon('lock'),
    i18nText('span', 'header.exitKids'),
  );

  const el = h(
    'div',
    { class: 'header__inner header__inner--kids' },
    brandLink(() => scrollToTop()),
    h('span', { class: 'badge badge--mint header__kids-badge' }, i18nText('span', 'header.kidsBadge')),
    h('span', { class: 'header__spacer' }),
    clock.el,
    exit,
  );
  return { el, clock: clock.update, focusTarget: () => firstRendered(exit, el.querySelector<HTMLElement>('.header__brand')), sync() {} };
}

// ---------------------------------------------------------------------------------------------------------------
// Pieces

function brandLink(onActivate: () => void): HTMLAnchorElement {
  // A real link (open in a new tab works); a plain click just returns to the live screen.
  const href = isKidsEntry() ? appUrl('kids/') : appUrl('');
  return h(
    'a',
    {
      class: 'header__brand',
      href,
      attrs: { 'aria-label': t('header.home'), 'data-i18n-aria-label': 'header.home' },
      on: {
        click: (e) => {
          const ev = e as MouseEvent;
          if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
          e.preventDefault();
          onActivate();
        },
      },
    },
    h('img', { class: 'header__logo', src: appUrl('icons/logo.svg'), alt: '', width: 40, height: 40, attrs: { decoding: 'async' } }),
    h('span', { class: 'header__wordmark', attrs: { 'aria-hidden': 'true' } }, 'Chiquinha', h('span', { class: 'header__wordmark-tv', text: 'TV' })),
  );
}

function navButton(key: string, onClick: () => void, className?: string, iconName?: IconName): HTMLButtonElement {
  return h(
    'button',
    { class: ['header__link', className], type: 'button', on: { click: onClick } },
    iconName ? icon(iconName) : null,
    i18nText('span', key),
  );
}

function iconButton(name: IconName, labelKey: string, onClick: () => void, className: string): HTMLButtonElement {
  return h(
    'button',
    {
      class: ['icon-btn', className],
      type: 'button',
      attrs: { 'aria-label': t(labelKey), 'data-i18n-aria-label': labelKey, title: t(labelKey), 'data-i18n-title': labelKey },
      on: { click: onClick },
    },
    icon(name),
  );
}

function createClock(className?: string): { el: HTMLTimeElement; update(now: number, force?: boolean): void } {
  const el = h('time', { class: ['header__clock', className] });
  let shown = -1;
  return {
    el,
    update(now, force = false) {
      const key = minuteKey(now);
      if (key === shown && !force) return;
      shown = key;
      setText(el, formatClock(now, locale()));
      setAttr(el, 'datetime', new Date(key * 60_000).toISOString());
      el.title = new Intl.DateTimeFormat(locale(), { weekday: 'long', day: 'numeric', month: 'long' }).format(now);
    },
  };
}

function themeName(theme: ThemePref): string {
  return t(`prefs.theme.${theme}`).toLocaleLowerCase(locale());
}

// ---------------------------------------------------------------------------------------------------------------
// Actions

function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? 'auto' : 'smooth';
}

function scrollToTop(): void {
  window.scrollTo({ top: 0, behavior: scrollBehavior() });
}

/** "Ao vivo": back to the screen; if the viewer paused (or autoplay was blocked) this click also resumes live. */
function goLive(ctx: AppContext): void {
  scrollToTop();
  const status = ctx.player.playerStatus;
  if (status === 'paused' || status === 'blocked') ctx.player.goLive();
}

function showGuide(ctx: AppContext): void {
  document.getElementById('guide')?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  ctx.bus.emit('guide:focus-now', {});
}

function enterKids(ctx: AppContext): void {
  ctx.store.set({ kids: true });
  scrollToTop();
}

/** Narrow screens: the navigation and the quick preferences in a sheet. */
function openMenu(ctx: AppContext, state: HeaderState, trigger: HTMLButtonElement): void {
  const { store, bus } = ctx;
  /** Filled once the sheet is open; the item handlers only run after that. */
  const sheet: { handle?: SheetHandle } = {};

  /** Scroll actions close the menu first. Actions that open another sheet open it first, so the player stays in
   * standby instead of re-tuning for a split second between the two sheets. */
  const thenClose = (fn: () => void) => () => {
    fn();
    sheet.handle?.close();
  };
  const closeThen = (fn: () => void) => () => {
    sheet.handle?.close();
    fn();
  };

  const item = (name: IconName, key: string, onClick: () => void, tone?: 'brand' | 'mint') =>
    h(
      'button',
      { class: 'header-menu__item', type: 'button', on: { click: onClick } },
      rowIcon(name, tone),
      i18nText('span', key, 'header-menu__label'),
      icon('chevronRight'),
    );

  const mine = hasUserChannels(ctx.grade.channels());
  const items = [
    item('radio', 'header.live', closeThen(() => goLive(ctx)), 'brand'),
    item('calendar', 'header.guide', closeThen(() => showGuide(ctx))),
    item(mine ? 'sparkles' : 'plus', mine ? 'header.mine' : 'header.create', thenClose(() => bus.emit('ui:open', { sheet: 'builder' }))),
    item('smile', 'header.kids', closeThen(() => enterKids(ctx)), 'mint'),
    state.installable ? item('download', 'header.installLabel', closeThen(() => void state.installable?.install())) : null,
    item('settings', 'header.settings', thenClose(() => bus.emit('ui:open', { sheet: 'settings' }))),
  ];
  const builderItem = items[2];
  if (builderItem) builderItem.dataset.kidsHide = '';

  const lang = languageControl(store.get().lang, (value) => store.set({ lang: value }));
  const theme = themeControl(store.get().theme, (value) => store.set({ theme: value }));
  const unsubscribe = [store.select((s) => s.lang, (v) => lang.set(v)), store.select((s) => s.theme, (v) => theme.set(v))];

  const pref = (labelKey: string, control: HTMLElement) =>
    h('div', { class: 'header-menu__pref' }, i18nText('span', labelKey, 'header-menu__pref-label'), control);

  trigger.setAttribute('aria-expanded', 'true');
  sheet.handle = openSheet({
    title: t('header.menu'),
    className: 'header-menu',
    body: [
      h('nav', { class: 'header-menu__list', attrs: { 'aria-label': t('header.nav') } }, items),
      h('div', { class: 'header-menu__prefs' }, pref('prefs.language', lang.el), pref('prefs.theme', theme.el)),
    ],
    onClose() {
      for (const off of unsubscribe) off();
      trigger.setAttribute('aria-expanded', 'false');
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Layout observers

/** Publish the real header height (safe-area included) as --header-h on :root. */
function publishHeight(root: HTMLElement, state: HeaderState): void {
  const publish = () => {
    const height = Math.round(root.getBoundingClientRect().height);
    if (!height || height === state.height) return;
    state.height = height;
    document.documentElement.style.setProperty('--header-h', `${height}px`);
  };
  state.height = 0;
  publish();
  if (typeof ResizeObserver === 'function') new ResizeObserver(publish).observe(root);
  else window.addEventListener('resize', publish);
}

/** Hairline under the header once the page scrolls, and which nav entry is current (live screen or guide). */
function trackScroll(root: HTMLElement, state: HeaderState, onSectionChange: () => void): void {
  let frame = 0;
  const measure = () => {
    frame = 0;
    root.classList.toggle('is-scrolled', window.scrollY > 2);
    const guide = document.getElementById('guide');
    if (!guide) return;
    const next = currentSection(guide.getBoundingClientRect().top, window.innerHeight, state.height);
    if (next === state.section) return;
    state.section = next;
    onSectionChange();
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(measure);
  };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  // The guide moves without any scroll while the modules above it render (player, now panel): re-measure then too.
  if (typeof ResizeObserver === 'function') {
    const layout = new ResizeObserver(schedule);
    for (const id of ['main', 'stage']) {
      const el = document.getElementById(id);
      if (el) layout.observe(el);
    }
  }
  schedule();
}
