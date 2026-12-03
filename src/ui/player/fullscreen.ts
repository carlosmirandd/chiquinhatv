/**
 * Fullscreen for the whole stage (player + bar), never for the iframe alone.
 *
 * In fullscreen the video takes the remaining height and a compact bar (channel, program, time, "Voltar ao vivo",
 * "Ativar som", CH±, exit) sits BELOW it — a squeeze-back layout, so nothing is ever drawn over the player.
 * iPhone Safari has no element fullscreen: a CSS pseudo-fullscreen (fixed, 100dvh, safe-area padding) is used instead.
 * Esc (and the Back key of TV remotes) leaves the pseudo mode; the browser handles Esc for the native one.
 */
import { isTypingTarget } from '../dom';
import { hasOpenSheet } from '../overlay';

type FsDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type FsElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type LockableOrientation = { lock?: (orientation: string) => Promise<void>; unlock?: () => void };

export interface FullscreenController {
  /** In fullscreen (native or pseudo). */
  readonly active: boolean;
  /** In the browser's own fullscreen (body-level overlays such as sheets are not visible there). */
  readonly isNative: boolean;
  enter(): void;
  exit(): void;
  toggle(): void;
  subscribe(listener: (active: boolean) => void): () => void;
}

/** Remote "Back" keys of common TV platforms (LG webOS 461, Samsung Tizen 10009). */
const BACK_KEYS = new Set(['Escape', 'BrowserBack', 'GoBack']);
const BACK_CODES = new Set([461, 10009]);
/** How long a fullscreen request may stay unanswered before the CSS mode takes over. */
const NATIVE_TIMEOUT_MS = 1200;

let current: FullscreenController | null = null;

/** Toggle the player fullscreen from anywhere (e.g. a remote-control shortcut). No-op before the panel mounts. */
export function toggleFullscreen(): void {
  current?.toggle();
}

/** True while the player stage is in fullscreen. */
export function isPlayerFullscreen(): boolean {
  return current?.active ?? false;
}

export function createFullscreen(stage: HTMLElement): FullscreenController {
  const doc = document as FsDocument;
  const el = stage as FsElement;
  const listeners = new Set<(active: boolean) => void>();
  let pseudo = false;
  let lastActive = false;
  let orientationLocked = false;
  /** The current request reached the browser's fullscreen (so the fallback must not kick in). */
  let nativeReached = false;
  let attempts = 0;
  /** Control that opened the fullscreen, focused again on the way out (keyboard and remote users). */
  let returnFocus: HTMLElement | null = null;

  const nativeElement = (): Element | null => doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
  const nativeSupported = (): boolean =>
    !!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled) &&
    (typeof el.requestFullscreen === 'function' || typeof el.webkitRequestFullscreen === 'function');
  const isNative = (): boolean => nativeElement() === stage;
  const isActive = (): boolean => pseudo || isNative();

  /** Phones: turn to landscape while in fullscreen (where the browser allows it). */
  function lockLandscape(): void {
    const orientation = window.screen?.orientation as (ScreenOrientation & LockableOrientation) | undefined;
    if (!orientation?.lock || !matchMedia('(pointer: coarse)').matches) return;
    orientation
      .lock('landscape')
      .then(() => (orientationLocked = true))
      .catch(() => {});
  }

  function unlockOrientation(): void {
    if (!orientationLocked) return;
    orientationLocked = false;
    try {
      (window.screen?.orientation as (ScreenOrientation & LockableOrientation) | undefined)?.unlock?.();
    } catch {}
  }

  function sync(): void {
    if (isNative()) {
      nativeReached = true;
      // A late native success replaces the CSS fallback.
      if (pseudo) {
        pseudo = false;
        document.removeEventListener('keydown', onKey, true);
      }
    }
    const active = isActive();
    stage.classList.toggle('player-stage--fs', active);
    stage.classList.toggle('player-stage--pseudo-fs', pseudo);
    document.documentElement.classList.toggle('player-fs-lock', pseudo);
    if (active === lastActive) return;
    lastActive = active;
    if (!active) {
      unlockOrientation();
      restoreFocus();
    }
    for (const l of [...listeners]) l(active);
  }

  const onKey = (e: KeyboardEvent): void => {
    if (!pseudo || hasOpenSheet() || isTypingTarget(e.target)) return;
    if (BACK_KEYS.has(e.key) || BACK_CODES.has(e.keyCode)) {
      e.preventDefault();
      e.stopPropagation();
      exitPseudo();
    }
  };

  function enterPseudo(): void {
    if (pseudo) return;
    pseudo = true;
    document.addEventListener('keydown', onKey, true);
    sync();
  }

  function exitPseudo(): void {
    if (!pseudo) return;
    pseudo = false;
    document.removeEventListener('keydown', onKey, true);
    sync();
  }

  function restoreFocus(): void {
    const target = returnFocus;
    returnFocus = null;
    const lost = !document.activeElement || document.activeElement === document.body;
    // Only if the focus was dropped, and only onto a control that is still shown.
    if (lost && target?.isConnected && target.offsetParent !== null) target.focus({ preventScroll: true });
  }

  function enter(): void {
    if (isActive()) return;
    returnFocus =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null;
    if (!nativeSupported()) {
      enterPseudo();
      return;
    }
    // requestFullscreen() runs synchronously inside the click; if the browser refuses, fall back to the CSS mode.
    let request: Promise<void> | void;
    try {
      request = el.requestFullscreen
        ? el.requestFullscreen({ navigationUI: 'hide' })
        : el.webkitRequestFullscreen?.();
    } catch {
      enterPseudo();
      return;
    }
    Promise.resolve(request).then(lockLandscape, enterPseudo);
    // Some embedded browsers (webviews, old WebKit) neither enter nor refuse: if nothing happened, use the CSS mode.
    nativeReached = false;
    const attempt = ++attempts;
    setTimeout(() => {
      if (attempt === attempts && !nativeReached && !isActive()) enterPseudo();
    }, NATIVE_TIMEOUT_MS);
  }

  function exit(): void {
    attempts++;
    if (pseudo) exitPseudo();
    if (!isNative()) return;
    try {
      const done = doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen?.();
      Promise.resolve(done).catch(() => {});
    } catch {}
  }

  document.addEventListener('fullscreenchange', sync);
  document.addEventListener('webkitfullscreenchange', sync);

  const controller: FullscreenController = {
    get active() {
      return isActive();
    },
    get isNative() {
      return isNative();
    },
    enter,
    exit,
    toggle: () => (isActive() ? exit() : enter()),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  current = controller;
  return controller;
}
