/**
 * TV / remote-control and keyboard experience.
 *
 * - One global key handler: every remote (Tizen, webOS, Android TV / Fire TV, HbbTV) and the PC keyboard are
 *   normalized by keys.ts, then dispatched here (mute, captions, full screen, info, guide, CH±, number entry,
 *   last channel, colour keys, help, Pause/Play…). Shortcuts never fire while the viewer types in a field.
 * - Pausing is never blocked: Pause (and Space / OK on the player) pauses, Play rejoins the schedule live.
 *   It listens last (bubble phase, on window) and skips keys another widget already handled (defaultPrevented)
 *   or owns: the guide grid and its day tabs, the parental keypad, form fields (see `ownsNavigation`).
 * - TV mode (html.tv, 10-foot UI): detected once from the user agent (or `?tv=1`), strong focus ring, spatial
 *   navigation with the arrows, Back never leaves the app, focus recovered when the YouTube iframe steals it, and a
 *   focused control of the player area is always scrolled fully into view.
 * - Screen Wake Lock while a program is playing.
 * - Sheets: keyboard/remote shortcuts and recent channels; `?debug=keys` opens a key tester.
 *
 * YouTube rules respected here: nothing is drawn over the player (number entry and banners are rendered by the
 * player module beside/below it, via `remote:digits` / `osd:info`); full screen is the player module's own
 * (squeeze-back layout of #stage, `toggleFullscreen()`); no Media Session or background-audio tricks.
 */
import './tv.css';
import './strings';
import { defaultChannelId, type AppContext } from '../../app/context';
import { t, tx } from '../../i18n';
import type { PlayerStatus } from '../../state/events';
import { storage } from '../../state/store';
import { isTypingTarget } from '../dom';
import { closeTopSheet, hasOpenSheet, toast } from '../overlay';
import { goLive } from '../player/actions';
import { isPlayerFullscreen, toggleFullscreen } from '../player/panel';
import { mediaKeyResult, pauseIntent } from '../player/state';
import { createBackGuard } from './backGuard';
import { decideTvMode } from './detect';
import {
  cancelEntry,
  checkTimeout,
  eraseDigit,
  IDLE,
  pressDigit,
  pressEnter,
  type DigitEntry,
  type DigitStep,
} from './digits';
import { openKeyTester } from './keyTester';
import { normalizeKey, TIZEN_KEYS, type Direction, type KeyAction } from './keys';
import { openRecentSheet } from './recent';
import { openShortcutsSheet } from './shortcuts';
import { focusElement, HOME_ATTR, isNavigable, moveFocus, navigableElements, topSheet } from './spatial';
import { ScreenWakeLock, type WakeLockLike } from './wakeLock';

const STORAGE_AUTO_APPLIED = 'chiquinhatv:tv:auto-applied:v1';

/** Player statuses in which #screen shows our own card (with buttons) instead of the video. */
const OWN_SCREENS: ReadonlySet<PlayerStatus> = new Set<PlayerStatus>([
  'consent',
  'off',
  'blocked',
  'error',
  'config-error',
  'intermission',
]);

/**
 * Widgets with their own keyboard model (roving focus, tabs, keypad): their arrows, Enter and PageUp/PageDown are
 * theirs, even the ones they let through unhandled (e.g. an arrow at the edge of the guide grid or the keypad).
 */
const OWN_KEYS_SELECTOR = '#guide [role="grid"], #guide [role="tablist"], .kids-gate__keypad';

/** Holding CH± repeats: at most one zap per this many ms. */
const ZAP_REPEAT_MS = 260;
/** Delay before taking focus back from the YouTube iframe (lets the click inside it finish). */
const IFRAME_REFOCUS_MS = 250;

// ---------------------------------------------------------------------------------------------------------------
// Platform helpers

interface TizenInputDevice {
  registerKey(name: string): void;
  getSupportedKeys?(): { name: string }[];
}

/** Ask Tizen to deliver the media/channel/colour/info/number buttons to the page (feature-detected). */
function registerTizenKeys(): number {
  const tizen = (window as unknown as { tizen?: { tvinputdevice?: TizenInputDevice } }).tizen;
  const device = tizen?.tvinputdevice;
  if (!device) return 0;
  let supported: Set<string> | null = null;
  try {
    const list = device.getSupportedKeys?.() ?? [];
    supported = list.length ? new Set(list.map((k) => k.name)) : null;
  } catch {}
  let registered = 0;
  for (const name of TIZEN_KEYS) {
    if (supported && !supported.has(name)) continue;
    try {
      device.registerKey(name);
      registered++;
    } catch {}
  }
  return registered;
}

/** A form field: its keys (caret, value, picker) are never channel or "go live" shortcuts. */
function isFormField(target: Element | null): boolean {
  if (!target) return false;
  if (isTypingTarget(target)) return true; // text inputs, textarea, select, contenteditable
  return target instanceof HTMLInputElement && target.type === 'range';
}

function scrollBehavior(): ScrollBehavior {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : 'smooth';
}

// ---------------------------------------------------------------------------------------------------------------

export function mountTv(ctx: AppContext): void {
  const { store, bus } = ctx;

  // ----- TV detection (once; afterwards the settings decide) -------------------------------------------------
  const decision = decideTvMode({
    userAgent: navigator.userAgent,
    search: location.search,
    platform: { tizen: 'tizen' in window, webos: 'webOS' in window || 'PalmSystem' in window },
    autoApplied: storage.read<boolean>(STORAGE_AUTO_APPLIED, false),
  });
  if (decision === 'force-on' || decision === 'auto-on') store.set({ tvMode: true });
  else if (decision === 'force-off') store.set({ tvMode: false });
  if (decision === 'auto-on') storage.write(STORAGE_AUTO_APPLIED, true);

  const tizenKeys = registerTizenKeys();
  const tvMode = () => store.get().tvMode;

  // ----- The player area ("home") ------------------------------------------------------------------------------
  // #screen becomes programmatically focusable (tabindex=-1, never in the Tab order): it is where the arrows zap
  // channels and where Back returns to. The iframe inside keeps tabindex=-1.
  const stage = () => document.getElementById('stage');
  const homeElement = (): HTMLElement => {
    const screen = document.getElementById('screen');
    if (!screen) {
      if (!document.body.hasAttribute('tabindex')) document.body.tabIndex = -1;
      return document.body;
    }
    if (!screen.hasAttribute('tabindex')) screen.tabIndex = -1;
    if (!screen.hasAttribute(HOME_ATTR)) screen.setAttribute(HOME_ATTR, '');
    return screen;
  };
  homeElement();

  const isPlayerArea = (el: Element | null): boolean => {
    if (!el || el === document.body || el === document.documentElement) return true;
    if (el.tagName === 'IFRAME') return true;
    return el.id === 'screen' || el.id === 'stage' || el.hasAttribute(HOME_ATTR);
  };

  /** The player is at least half on screen (arrow keys zap only then outside TV mode, so the page still scrolls). */
  const playerInView = (): boolean => {
    const el = document.getElementById('screen') ?? stage();
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (!r.height) return false;
    const visible = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
    return visible >= r.height / 2;
  };

  const firstControlIn = (root: Element | null): HTMLElement | null => {
    if (!root) return null;
    return navigableElements(root).find((el) => !el.hasAttribute(HOME_ATTR)) ?? null;
  };

  /** Focus the player area: its own card's first button when it shows one, else #screen itself. */
  const focusPlayerArea = (scrollTop: boolean) => {
    const target = firstControlIn(document.getElementById('screen')) ?? homeElement();
    target.focus({ preventScroll: true });
    if (scrollTop && window.scrollY > 0) window.scrollTo({ top: 0, behavior: scrollBehavior() });
  };

  /** TV mode start: the own-screen button (consent, "tap to watch"…) or the now panel's first control. */
  let userMovedFocus = false;
  const focusInitial = (): boolean => {
    const target =
      firstControlIn(document.getElementById('screen')) ??
      firstControlIn(document.getElementById('now-panel'));
    if (target) {
      focusElement(target);
      return true;
    }
    homeElement().focus({ preventScroll: true });
    return false;
  };

  let initialTimer: number | undefined;
  const scheduleInitialFocus = () => {
    window.clearTimeout(initialTimer);
    let attempts = 0;
    // The panel renders once the grade is loaded: retry briefly until a control exists.
    const attempt = () => {
      if (!tvMode() || userMovedFocus || hasOpenSheet()) return;
      if (!isPlayerArea(document.activeElement)) return;
      if (focusInitial() || ++attempts >= 20) return;
      initialTimer = window.setTimeout(attempt, 250);
    };
    attempt();
  };

  // ----- Back guard (TV mode): a Back that turns into history.back() must not leave the app ------------------
  const guard = createBackGuard(() => void handleBack());

  store.select(
    (s) => s.tvMode,
    (on) => {
      if (on) {
        guard.enable();
        userMovedFocus = false;
        scheduleInitialFocus();
      } else {
        guard.disable();
      }
    },
    { immediate: true },
  );

  // In TV mode, when an own screen with a button appears (off, "tap to watch"…) or the focused button
  // disappears with it, put the focus where the remote can reach it.
  bus.on('player:status', ({ status }) => {
    if (!tvMode()) return;
    requestAnimationFrame(() => {
      if (hasOpenSheet()) return;
      const active = document.activeElement;
      const lost = !active || active === document.body;
      if (OWN_SCREENS.has(status) && (isPlayerArea(active) || !userMovedFocus)) {
        const button = firstControlIn(document.getElementById('screen'));
        if (button) {
          button.focus({ preventScroll: true });
          return;
        }
      }
      if (lost) focusPlayerArea(false);
    });
  });

  // ----- Number entry -----------------------------------------------------------------------------------------
  let entry: DigitEntry = IDLE;
  let digitTimer: number | undefined;

  const tunableNumbers = () =>
    ctx.grade
      .channels()
      .filter((c) => ctx.canTune(c))
      .map((c) => c.number);

  const tuneNumber = (n: number) => {
    const channel = ctx.grade.channelByNumber(n);
    if (!channel || !ctx.canTune(channel)) {
      toast(t('tv.toast.notFound', String(n)), { icon: 'alert' });
      return;
    }
    if (channel.id === store.get().channelId) bus.emit('osd:info', { reason: 'info' });
    else ctx.tune(channel.id);
  };

  const applyDigits = (step: DigitStep) => {
    const before = entry.digits;
    entry = step.entry;
    window.clearTimeout(digitTimer);
    if (entry.deadline !== null) {
      digitTimer = window.setTimeout(
        () => applyDigits(checkTimeout(entry, Date.now())),
        Math.max(0, entry.deadline - Date.now()) + 20,
      );
    }
    if (entry.digits !== before) bus.emit('remote:digits', { digits: entry.digits });
    if (step.commit !== null) tuneNumber(step.commit);
  };

  // ----- Actions ------------------------------------------------------------------------------------------------
  let lastZap = 0;
  const zap = (delta: 1 | -1, repeat: boolean) => {
    const now = Date.now();
    if (repeat && now - lastZap < ZAP_REPEAT_MS) return;
    lastZap = now;
    ctx.zap(delta);
  };

  const lastChannel = () => {
    const prev = store.get().previousChannelId;
    const channel = prev ? ctx.grade.channel(prev) : undefined;
    if (!channel || !ctx.canTune(channel)) {
      toast(t('tv.toast.noPrevious'), { icon: 'info' });
      return;
    }
    ctx.lastChannel();
  };

  const toggleMute = () => {
    const muted = !store.get().muted;
    store.set({ muted });
    toast(t(muted ? 'tv.toast.soundOff' : 'tv.toast.soundOn'), {
      icon: muted ? 'volumeOff' : 'volume',
      duration: 1600,
    });
  };

  const toggleCaptions = () => {
    const captions = !store.get().captions;
    store.set({ captions });
    toast(t(captions ? 'tv.toast.captionsOn' : 'tv.toast.captionsOff'), { icon: 'cc', duration: 1600 });
  };

  const toggleFavorite = () => {
    const id = store.get().channelId;
    const channel = id ? ctx.grade.channel(id) : undefined;
    if (!id || !channel) {
      toast(t('tv.toast.nothingTuned'), { icon: 'info' });
      return;
    }
    const favorites = store.get().favorites;
    const had = favorites.includes(id);
    store.set({ favorites: had ? favorites.filter((f) => f !== id) : [...favorites, id] });
    const name = `${channel.number} ${tx(channel.name)}`;
    toast(t(had ? 'tv.toast.favRemoved' : 'tv.toast.favAdded', name), { icon: had ? 'star' : 'starFilled' });
  };

  /** Blue key: enters kids mode; leaving it always goes through the parental gate (kids module). */
  const kidsKey = () => {
    if (store.get().kids) {
      bus.emit('ui:open', { sheet: 'parental' });
      return;
    }
    store.set({ kids: true });
    const id = store.get().channelId;
    const channel = id ? ctx.grade.channel(id) : undefined;
    if (!channel || !ctx.canTune(channel)) {
      const fallback = defaultChannelId(ctx);
      if (fallback) ctx.tune(fallback);
    }
    toast(t('tv.toast.kidsOn'), { icon: 'smile' });
  };

  // F: the player module's full screen (squeeze-back #stage; CSS pseudo-fullscreen where the API is missing).

  /** G / Guide / green: the guide jumps to "now" and takes the focus. */
  const openGuide = () => {
    bus.emit('guide:focus-now', {});
    requestAnimationFrame(() => {
      const guide = document.getElementById('guide');
      if (!guide) return;
      if (!guide.contains(document.activeElement)) {
        const active = guide.querySelector<HTMLElement>('[role="grid"] [tabindex="0"]');
        const target = active && isNavigable(active) ? active : firstControlIn(guide);
        if (target) focusElement(target);
        else guide.focus({ preventScroll: true });
      }
      const r = guide.getBoundingClientRect();
      if (r.top > window.innerHeight * 0.75 || r.bottom < 0)
        guide.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    });
  };

  const openShortcuts = () => openShortcutsSheet({ tvMode: tvMode() });
  const openRecent = () => openRecentSheet(ctx);

  /** What Pause/Continue would do now (null while one of our own screens replaces the video). */
  const currentPauseIntent = () => pauseIntent(ctx.player.playerStatus, ctx.player.iframe !== null);

  /**
   * Media keys: Pause pauses (never blocked), Play rejoins the schedule live after a pause ("Voltar ao vivo"),
   * Play/Pause toggles. A key with nothing to do shows what's on.
   */
  const playPause = (only: 'play' | 'pause' | undefined) => {
    const result = mediaKeyResult(only ?? 'toggle', currentPauseIntent());
    if (result === 'pause') ctx.player.pause();
    else if (result === 'resume') goLive(ctx);
    else bus.emit('osd:info', { reason: 'info' });
  };

  /** Space / OK on the player itself: pause, or rejoin live after a pause; elsewhere OK keeps "back to live". */
  const togglePlayer = () => {
    if (currentPauseIntent() === 'pause') ctx.player.pause();
    else goLive(ctx);
  };

  /** The key is meant for the player: it is focused (or the iframe), or nothing is and the player is in view. */
  const aimsAtPlayer = (target: Element | null, tv: boolean): boolean => {
    if (!isPlayerArea(target)) return false;
    const nothingFocused = !target || target === document.body || target === document.documentElement;
    return !nothingFocused || tv || playerInView();
  };

  /**
   * Back / Escape: close the top sheet → cancel a number being typed → leave full screen → bring the focus back
   * from the guide (or anywhere off-screen) to the player. Never leaves the app. Returns true when it did something.
   * (In the CSS pseudo-fullscreen the player module takes Esc/Back first and stops it: it never reaches here.)
   */
  function handleBack(): boolean {
    if (closeTopSheet()) return true;
    if (entry.digits) {
      applyDigits(cancelEntry());
      return true;
    }
    if (isPlayerFullscreen()) {
      toggleFullscreen();
      return true;
    }
    const active = document.activeElement;
    if (!isPlayerArea(active)) {
      const deep = !!active?.closest('#guide, #site-footer');
      if (deep || !playerInView()) {
        focusPlayerArea(true);
        return true;
      }
    }
    return false;
  }

  /** TV mode: OK on a checkbox/radio toggles it, on a select opens its list (remotes have no Space key). */
  const activateWithOk = (target: Element | null, e: KeyboardEvent): void => {
    if (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio')) {
      e.preventDefault();
      target.click();
    } else if (target instanceof HTMLSelectElement) {
      const picker = target as HTMLSelectElement & { showPicker?: () => void };
      try {
        picker.showPicker?.();
        e.preventDefault();
      } catch {}
    }
  };

  /**
   * Arrows that the focused element needs for itself in TV mode: caret moves inside a text field (until its
   * edge), a range slider's left/right, and anything inside the guide grid (it has its own roving focus).
   */
  const keepsArrow = (target: Element | null, dir: Direction): boolean => {
    if (!target) return false;
    if (target.closest('[role="grid"]')) return true;
    if (target instanceof HTMLInputElement) {
      if (target.type === 'range') return dir === 'left' || dir === 'right';
      if (!isTypingTarget(target)) return false;
      if (dir === 'up' || dir === 'down') return false;
      try {
        const start = target.selectionStart;
        const end = target.selectionEnd;
        if (start === null || end === null) return false;
        if (start !== end) return true;
        return dir === 'left' ? start > 0 : end < target.value.length;
      } catch {
        return false;
      }
    }
    if (target instanceof HTMLTextAreaElement) {
      const { selectionStart: start, selectionEnd: end, value } = target;
      if (start !== end) return true;
      if (dir === 'up' || dir === 'left') return start > 0;
      return end < value.length;
    }
    if (target instanceof HTMLElement && target.isContentEditable) return true;
    return false; // selects included: in TV mode OK opens them, the arrows move on
  };

  /** Arrows, Enter/OK and PageUp/PageDown (not the dedicated CH± keys) inside a widget that owns them. */
  const ownsNavigation = (target: Element | null, action: KeyAction): boolean =>
    (action.type === 'arrow' || action.type === 'enter' || (action.type === 'channel' && !action.dedicated)) &&
    !!target?.closest(OWN_KEYS_SELECTOR);

  // ----- The key handler --------------------------------------------------------------------------------------
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return;
    if (spaceOnPlayer(e)) return;
    const action = normalizeKey(e);
    if (!action) return;
    const tv = tvMode();
    const target = e.target instanceof Element ? e.target : null;
    const typing = isTypingTarget(target);
    if (action.type === 'arrow' || action.type === 'enter') userMovedFocus = true;
    if (ownsNavigation(target, action)) return;

    // 1) A sheet is open: it owns the keyboard (its focus trap handles Tab). Back/Escape close it; in TV mode
    //    the arrows move between its controls.
    if (hasOpenSheet()) {
      if (action.type === 'back' || (action.type === 'backspace' && !typing)) {
        e.preventDefault();
        guard.noteKeyBack();
        closeTopSheet();
      } else if (tv && action.type === 'arrow' && !keepsArrow(target, action.dir)) {
        e.preventDefault();
        moveFocus(action.dir, { scope: topSheet() });
      } else if (tv && action.type === 'enter') {
        activateWithOk(target, e);
      }
      return;
    }

    // 2) Typing in a field: shortcuts are off. In TV mode the arrows can still leave the field and Back works.
    if (typing) {
      if (tv && action.type === 'arrow' && !keepsArrow(target, action.dir)) {
        e.preventDefault();
        moveFocus(action.dir);
      } else if (tv && action.type === 'back') {
        // Back from a field (the on-screen keyboard already closed): leave it, towards the TV.
        e.preventDefault();
        guard.noteKeyBack();
        if (!handleBack()) focusPlayerArea(false);
      } else if (tv && action.type === 'enter' && target instanceof HTMLSelectElement) {
        activateWithOk(target, e);
      }
      return;
    }

    dispatch(action, e, target, tv);
  };

  /**
   * Space on the focused player pauses / continues (like YouTube). Only there: elsewhere Space keeps its job
   * (buttons, page scroll), and a shortcut active only on its own focused element stays clear of WCAG 2.1.4.
   */
  const spaceOnPlayer = (e: KeyboardEvent): boolean => {
    if (e.key !== ' ' || e.altKey || e.ctrlKey || e.metaKey || hasOpenSheet()) return false;
    const target = e.target instanceof Element ? e.target : null;
    if (!target || target === document.body || target === document.documentElement || !isPlayerArea(target))
      return false;
    e.preventDefault();
    if (!e.repeat) togglePlayer();
    return true;
  };

  const dispatch = (action: KeyAction, e: KeyboardEvent, target: Element | null, tv: boolean) => {
    const inPlayerArea = isPlayerArea(target);
    const inGrid = !!target?.closest('[role="grid"]');
    const handled = () => e.preventDefault();

    switch (action.type) {
      case 'digit':
        handled();
        // A held digit key would otherwise type "111…".
        if (!e.repeat) applyDigits(pressDigit(entry, action.digit, tunableNumbers(), Date.now()));
        return;

      case 'enter':
        if (entry.digits) {
          handled();
          applyDigits(pressEnter(entry));
        } else if (inPlayerArea) {
          handled();
          // OK on the player toggles the pause (remotes without a Pause key); with nothing focused and the player
          // out of view it only rejoins live, as before.
          if (!aimsAtPlayer(target, tv)) ctx.player.goLive();
          else if (!e.repeat) togglePlayer();
        } else if (tv) {
          activateWithOk(target, e);
        }
        return;

      case 'back': {
        guard.noteKeyBack();
        const did = handleBack();
        // On a TV, Back must never fall through to the browser (it would leave the app).
        if (did || tv) handled();
        return;
      }

      case 'backspace':
        handled();
        if (entry.digits) applyDigits(eraseDigit(entry, Date.now()));
        else lastChannel();
        return;

      case 'arrow': {
        if (inGrid || keepsArrow(target, action.dir)) return;
        const vertical = action.dir === 'up' || action.dir === 'down';
        if (vertical && inPlayerArea && (tv || playerInView())) {
          handled();
          zap(action.dir === 'up' ? 1 : -1, e.repeat);
          return;
        }
        if (!tv) return;
        handled();
        if (inPlayerArea && target !== homeElement()) {
          // Nothing focused yet: start from the natural first control.
          if (!focusInitial()) moveFocus(action.dir, { from: homeElement() });
          return;
        }
        moveFocus(action.dir);
        return;
      }

      case 'channel':
        if (!action.dedicated) {
          // PageUp/PageDown: always CH± in TV mode (LG remotes send them); on a computer only over the player,
          // so they still scroll the page elsewhere. Never on a field (a range slider pages its value).
          if (inGrid || isFormField(target) || !(tv || (inPlayerArea && playerInView()))) return;
        }
        handled();
        zap(action.delta, e.repeat);
        return;

      case 'previousChannel':
        handled();
        if (!e.repeat) lastChannel();
        return;

      case 'color':
        handled();
        if (e.repeat) return;
        if (action.color === 'red') toggleFavorite();
        else if (action.color === 'green') openGuide();
        else if (action.color === 'yellow') openRecent();
        else kidsKey();
        return;
    }

    // Simple one-shot actions: never repeat while the key is held.
    if (e.repeat) {
      handled();
      return;
    }
    switch (action.type) {
      case 'info':
        handled();
        bus.emit('osd:info', { reason: 'info' });
        return;
      case 'guide':
        handled();
        openGuide();
        return;
      case 'mute':
        handled();
        toggleMute();
        return;
      case 'captions':
        handled();
        toggleCaptions();
        return;
      case 'fullscreen':
        handled();
        toggleFullscreen();
        return;
      case 'random':
        handled();
        ctx.randomChannel();
        return;
      case 'help':
        handled();
        openShortcuts();
        return;
      case 'playPause':
        handled();
        playPause(action.only);
        return;
    }
  };

  // Bubble phase on window = after everyone else: the guide grid and tabs, the keypad, the builder lists and the
  // player's pseudo-fullscreen Esc see the key first; what they handle arrives here defaultPrevented, or not at all.
  window.addEventListener('keydown', onKeyDown);
  // A Back key handled by anyone (e.g. the player leaving its pseudo-fullscreen) also explains the popstate a TV
  // browser may fire right after it: the Back guard must not act on that press a second time.
  window.addEventListener(
    'keydown',
    (e) => {
      if (normalizeKey(e)?.type === 'back') guard.noteKeyBack();
    },
    true,
  );

  // ----- Focus recovery from the YouTube iframe ---------------------------------------------------------------
  // A click on the video (or a pointer remote) moves the focus into the iframe, where the remote keys are lost.
  // Shortly after, bring the focus back to the app (the iframe itself has tabindex=-1).
  let lastFocus: HTMLElement | null = null;
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (el instanceof HTMLElement && el.tagName !== 'IFRAME' && el !== document.body) {
      lastFocus = el;
      if (tvMode()) requestAnimationFrame(() => revealFocused(el));
    }
  });

  /**
   * TV mode: a control of the player area focused without scrolling (a button that replaced another, an own screen
   * appearing, the initial focus) must still be seen from the sofa: scroll it fully into view (the sticky header is
   * cleared by `scroll-padding`). Arrow moves already scroll (spatial.ts); the guide manages its own scrolling.
   */
  const revealFocused = (el: HTMLElement) => {
    if (!tvMode() || el !== document.activeElement || el.hasAttribute(HOME_ATTR) || !el.closest('#stage'))
      return;
    const r = el.getBoundingClientRect();
    const top = document.getElementById('app-header')?.getBoundingClientRect().bottom ?? 0;
    const margin = 8; // room for the focus ring
    if (r.top >= Math.max(0, top) + margin && r.bottom <= window.innerHeight - margin) return;
    try {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: scrollBehavior() });
    } catch {
      el.scrollIntoView(false);
    }
  };
  window.addEventListener('blur', () => {
    window.setTimeout(() => {
      if (document.hidden || !document.hasFocus()) return; // another tab/app took the focus: leave it alone
      if (!(document.activeElement instanceof HTMLIFrameElement)) return;
      const back =
        tvMode() && lastFocus?.isConnected && isNavigable(lastFocus) && !lastFocus.closest('.sheet-backdrop')
          ? lastFocus
          : homeElement();
      back.focus({ preventScroll: true });
    }, IFRAME_REFOCUS_MS);
  });

  // ----- Screen Wake Lock while playing ----------------------------------------------------------------------
  const wakeApi: WakeLockLike | null =
    'wakeLock' in navigator && navigator.wakeLock ? navigator.wakeLock : null;
  const wakeLock = new ScreenWakeLock(wakeApi, () => document.visibilityState === 'visible');
  const syncWakeLock = (status: PlayerStatus) => void wakeLock.setWanted(status === 'playing');
  bus.on('player:status', ({ status }) => syncWakeLock(status));
  syncWakeLock(ctx.player.playerStatus);
  document.addEventListener('visibilitychange', () => void wakeLock.refresh());

  // ----- Sheets ------------------------------------------------------------------------------------------------
  bus.on('ui:open', ({ sheet }) => {
    if (sheet === 'shortcuts') openShortcuts();
    else if (sheet === 'recent') openRecent();
  });

  if (new URLSearchParams(location.search).get('debug') === 'keys') {
    // After the other modules mounted (and their first-run screens settled).
    window.setTimeout(() => openKeyTester({ tvMode: tvMode(), tizenKeys }), 300);
  }
}
