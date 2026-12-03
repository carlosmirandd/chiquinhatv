/**
 * Shared overlay primitives: toasts and sheets (accessible modal dialogs with focus trap; Esc/Back close them
 * through the tv module's key handler).
 *
 * Toasts with an action (Desfazer, Atualizar…) stay 20 s, and a toast waits while it is pointed at or holds focus.
 * While a sheet is open the toast stack lives inside the top sheet (still drawn at the bottom of the screen), so
 * keyboard, screen-reader and TV-remote users can reach its action from the dialog.
 */
import { t } from '../i18n';
import { h } from './dom';
import { icon, type IconName } from './icons';
import { placeToasts, type Box } from './toastPlacement';

// ---------- Toasts ----------
let toastHost: HTMLElement | null = null;

/** Player statuses in which the YouTube iframe shows: nothing of ours may be drawn over #screen then. */
const VIDEO_STATUSES: ReadonlySet<string> = new Set(['tuning', 'playing', 'paused']);
/** Space between the toast stack and the header, the screen edges or the player (px). */
const TOAST_GAP = 12;

export interface ToastOptions {
  icon?: IconName;
  action?: { label: string; run: () => void };
  /** ms; default 3200 (20 000 with an action, so there is time to reach it). */
  duration?: number;
}

/** After the pointer or the focus leaves a toast, it stays at least this long (ms). */
const TOAST_AFTER_HOLD = 2000;

export interface DismissTimer {
  /** Pause (true) or resume (false) the countdown. */
  hold(on: boolean): void;
  cancel(): void;
}

/** Countdown of a toast: paused while held (hover, focus), resumed with the time left (at least `minAfterHold`). */
export function createDismissTimer(duration: number, onExpire: () => void, minAfterHold = TOAST_AFTER_HOLD): DismissTimer {
  let left = duration;
  let startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(onExpire, left);
  let held = false;
  let cancelled = false;
  return {
    hold(on) {
      if (cancelled || on === held) return;
      held = on;
      if (on) {
        clearTimeout(timer);
        left -= Date.now() - startedAt;
      } else {
        left = Math.max(left, minAfterHold);
        startedAt = Date.now();
        timer = setTimeout(onExpire, left);
      }
    },
    cancel() {
      cancelled = true;
      clearTimeout(timer);
    },
  };
}

export function toast(message: string, opts: ToastOptions = {}): void {
  const host = toastHost ?? createToastHost();
  const el = h('div', { class: 'toast' }, opts.icon ? icon(opts.icon) : null, h('span', { text: message }));
  let left = false;
  const dismiss = () => {
    if (left) return;
    left = true;
    timer.cancel();
    el.classList.add('is-leaving');
    setTimeout(() => {
      el.remove();
      placeToastHost();
    }, 260);
  };
  if (opts.action) {
    const { label, run } = opts.action;
    el.append(h('button', { text: label, on: { click: () => (run(), dismiss()) } }));
  }
  const timer = createDismissTimer(opts.duration ?? (opts.action ? 20_000 : 3200), dismiss);
  // Pointed at or focused: the toast waits (WCAG 2.2.1).
  let hovered = false;
  let focused = false;
  const sync = () => timer.hold(hovered || focused);
  el.addEventListener('mouseenter', () => ((hovered = true), sync()));
  el.addEventListener('mouseleave', () => ((hovered = false), sync()));
  el.addEventListener('focusin', () => ((focused = true), sync()));
  el.addEventListener('focusout', (e) => {
    if (e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) return;
    focused = false;
    sync();
  });
  // Into the right parent first (the top sheet, the fullscreen element or the page), then the message: the live
  // region is not moved while it announces.
  const parent = toastParent();
  if (host.parentElement !== parent) parent.append(host);
  host.append(el);
  while (host.children.length > 3) host.firstElementChild?.remove();
  // Placed before the next paint: the new toast never shows, even for a frame, over the video.
  placeToastHost();
}

function createToastHost(): HTMLElement {
  const host = h('div', { class: 'toasts', attrs: { role: 'status', 'aria-live': 'polite' } });
  toastHost = host;
  let frame = 0;
  const later = () => {
    if (frame || !host.childElementCount) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      placeToastHost();
    });
  };
  window.addEventListener('resize', later, { passive: true });
  window.addEventListener('scroll', later, { passive: true });
  document.addEventListener('fullscreenchange', placeToastHost);
  document.addEventListener('webkitfullscreenchange', placeToastHost);
  const screen = document.getElementById('screen');
  if (screen) new MutationObserver(later).observe(screen, { attributes: true, attributeFilter: ['data-status', 'class'] });
  return host;
}

/**
 * In the browser's fullscreen only the fullscreen element is painted: the stack goes inside it (the player's
 * squeeze-back #stage). Never inside an iframe (YouTube's own fullscreen, where nothing of ours may show).
 * Otherwise, while a sheet is open, inside the top sheet: a modal dialog keeps keyboard, screen-reader and remote
 * focus within itself, so a toast's action ("Desfazer") must be part of it. The stack is position: fixed, so it is
 * still drawn at the bottom of the screen.
 */
function toastParent(): HTMLElement {
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  const fs = doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
  if (fs instanceof HTMLElement && !(fs instanceof HTMLIFrameElement)) return fs;
  return openSheets[openSheets.length - 1]?.root ?? document.body;
}

/** Keep the toasts' buttons out of the Tab order while the stack is parked below the screen (nothing to see). */
function setToastActionsReachable(host: HTMLElement, reachable: boolean): void {
  for (const b of host.querySelectorAll('button')) {
    if (reachable) b.removeAttribute('tabindex');
    else b.tabIndex = -1;
  }
}

/** The player area while a video shows (tuning/playing/paused), or null. */
function videoBox(): Box | null {
  const screen = document.getElementById('screen');
  if (!screen || !VIDEO_STATUSES.has(screen.dataset.status ?? '')) return null;
  const r = screen.getBoundingClientRect();
  return r.width && r.height ? { top: r.top, right: r.right, bottom: r.bottom, left: r.left } : null;
}

/** Keep the toast stack off the player: back to the stylesheet's bottom-center, then move it if needed. */
function placeToastHost(): void {
  const host = toastHost;
  if (!host) return;
  const parent = toastParent();
  if (host.parentElement !== parent) parent.append(host);
  const style = host.style;
  style.top = style.bottom = style.left = style.right = style.transform = style.justifyItems = '';
  setToastActionsReachable(host, true);
  if (!host.childElementCount) return;
  const avoid = videoBox();
  if (!avoid) return;
  const rect = host.getBoundingClientRect();
  const root = document.documentElement;
  const viewport = { width: root.clientWidth, height: root.clientHeight };
  const header = parent === document.body ? document.getElementById('app-header') : null;
  const placement = placeToasts({
    viewport,
    size: { width: rect.width, height: rect.height },
    avoid,
    topInset: Math.max(0, header?.getBoundingClientRect().bottom ?? 0),
    bottomInset: viewport.height - rect.bottom,
    gap: TOAST_GAP,
  });
  if (placement.anchor === 'bottom') return;
  if (placement.top >= viewport.height) setToastActionsReachable(host, false);
  style.top = `${Math.round(placement.top)}px`;
  style.bottom = 'auto';
  if (placement.align === 'end') {
    style.left = 'auto';
    style.right = `${TOAST_GAP}px`;
    style.transform = 'none';
    style.justifyItems = 'end';
  }
}

// ---------- Sheets ----------
export interface SheetOptions {
  title: string;
  /** Wider layout for content-heavy sheets. */
  wide?: boolean;
  /** Body content. */
  body: Node | Node[];
  footer?: Node | Node[];
  /** Called after the sheet is removed. */
  onClose?: () => void;
  /** Return false to keep the sheet open (e.g. parental gate). */
  canClose?: () => boolean;
  /** Element to focus first (default: first focusable in body). */
  initialFocus?: HTMLElement;
  className?: string;
}

export interface SheetHandle {
  close(): void;
  root: HTMLElement;
  body: HTMLElement;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

let openSheets: SheetHandle[] = [];
const sheetListeners = new Set<(open: boolean) => void>();

/**
 * Called with true when the first sheet opens and false when the last one closes. The player uses it to
 * stop and hide the video while a sheet covers it (nothing may be drawn over a YouTube player).
 */
export function onSheetsChanged(listener: (open: boolean) => void): () => void {
  sheetListeners.add(listener);
  return () => sheetListeners.delete(listener);
}

function notifySheets(open: boolean): void {
  for (const l of sheetListeners) l(open);
}

/**
 * Where Tab goes inside a modal sheet: an item to focus, or null to let the browser move focus. `items` are the
 * sheet's tabbable elements in document order; `inside` tells whether `active` is within the sheet; `follows(item)`
 * whether `item` comes after `active` in the document. Wraps at both ends, brings focus back from outside, and also
 * wraps from an element that is not tabbable (tabindex="-1", e.g. the question of the locked parental gate) when no
 * item comes after it (Tab) or before it (Shift+Tab), where the browser would leave the sheet.
 */
export function tabTrapTarget<T>(
  items: readonly T[],
  active: T | null,
  backwards: boolean,
  inside: boolean,
  follows: (item: T) => boolean,
): T | null {
  if (!items.length) return null;
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const i = active === null ? -1 : items.indexOf(active);
  if (i >= 0) {
    if (backwards && i === 0) return last;
    if (!backwards && i === items.length - 1) return first;
    return null;
  }
  if (!inside) return backwards ? last : first;
  if (backwards) return items.some((item) => !follows(item)) ? null : last;
  return items.some(follows) ? null : first;
}

/** Close the top-most sheet; returns true if one was closed (used by Back/Escape handlers). */
export function closeTopSheet(): boolean {
  const top = openSheets[openSheets.length - 1];
  if (!top) return false;
  top.close();
  return true;
}

export function hasOpenSheet(): boolean {
  return openSheets.length > 0;
}

export function openSheet(opts: SheetOptions): SheetHandle {
  const previousFocus = document.activeElement as HTMLElement | null;
  const titleId = `sheet-title-${Math.random().toString(36).slice(2, 8)}`;
  const closeBtn = h('button', {
    class: 'icon-btn',
    attrs: { 'aria-label': t('common.close'), type: 'button' },
    on: { click: () => handle.close() },
  }, icon('close'));
  const body = h('div', { class: 'sheet__body' }, opts.body);
  const sheet = h(
    'div',
    {
      class: ['sheet', opts.wide && 'sheet--wide', opts.className],
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
    },
    h('div', { class: 'sheet__header' }, h('h2', { class: 'sheet__title', id: titleId, text: opts.title }), closeBtn),
    body,
    opts.footer ? h('div', { class: 'sheet__footer' }, opts.footer) : null,
  );
  const backdrop = h('div', { class: 'sheet-backdrop' }, sheet);
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) handle.close();
  });

  const onKey = (e: KeyboardEvent) => {
    if (openSheets[openSheets.length - 1] !== handle) return;
    if (e.key === 'Tab') {
      const items = [...sheet.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      const active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      const target = tabTrapTarget(
        items,
        active,
        e.shiftKey,
        !!active && sheet.contains(active),
        (item) => !!active && !!(active.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING),
      );
      if (target) {
        e.preventDefault();
        target.focus();
      }
    }
  };

  let closed = false;
  const handle: SheetHandle = {
    root: sheet,
    body,
    close() {
      if (closed) return;
      if (opts.canClose && !opts.canClose()) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      openSheets = openSheets.filter((s) => s !== handle);
      // Toasts shown inside this sheet go on showing in the next sheet or the page.
      if (toastHost && sheet.contains(toastHost)) placeToastHost();
      backdrop.remove();
      if (!openSheets.length) {
        document.body.classList.remove('is-locked');
        notifySheets(false);
      }
      previousFocus?.focus?.({ preventScroll: true });
      opts.onClose?.();
    },
  };

  document.addEventListener('keydown', onKey, true);
  document.body.append(backdrop);
  document.body.classList.add('is-locked');
  openSheets.push(handle);
  if (openSheets.length === 1) notifySheets(true);
  // A toast still showing (with its action) moves into the new sheet, where focus is kept.
  if (toastHost?.childElementCount) placeToastHost();
  requestAnimationFrame(() => {
    const target = opts.initialFocus ?? body.querySelector<HTMLElement>(FOCUSABLE) ?? closeBtn;
    target.focus({ preventScroll: true });
  });
  return handle;
}
