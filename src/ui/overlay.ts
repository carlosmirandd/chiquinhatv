/**
 * Shared overlay primitives: toasts and sheets (accessible modal dialogs with focus trap, Esc/Back to close).
 */
import { t } from '../i18n';
import { h } from './dom';
import { icon, type IconName } from './icons';

// ---------- Toasts ----------
let toastHost: HTMLElement | null = null;

export interface ToastOptions {
  icon?: IconName;
  action?: { label: string; run: () => void };
  /** ms; default 3200 (6000 with an action). */
  duration?: number;
}

export function toast(message: string, opts: ToastOptions = {}): void {
  if (!toastHost) {
    toastHost = h('div', { class: 'toasts', attrs: { role: 'status', 'aria-live': 'polite' } });
    document.body.append(toastHost);
  }
  const el = h('div', { class: 'toast' }, opts.icon ? icon(opts.icon) : null, h('span', { text: message }));
  if (opts.action) {
    const { label, run } = opts.action;
    el.append(h('button', { text: label, on: { click: () => (run(), dismiss()) } }));
  }
  const dismiss = () => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 260);
  };
  toastHost.append(el);
  while (toastHost.children.length > 3) toastHost.firstElementChild?.remove();
  setTimeout(dismiss, opts.duration ?? (opts.action ? 6000 : 3200));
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
      if (!items.length) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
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
      backdrop.remove();
      openSheets = openSheets.filter((s) => s !== handle);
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
  requestAnimationFrame(() => {
    const target = opts.initialFocus ?? body.querySelector<HTMLElement>(FOCUSABLE) ?? closeBtn;
    target.focus({ preventScroll: true });
  });
  return handle;
}
