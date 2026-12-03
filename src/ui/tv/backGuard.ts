/**
 * Back-button guard for TV mode.
 *
 * Several TV browsers (Android TV / Fire TV browsers, some webOS and Tizen builds) turn the remote's Back button
 * into `history.back()` without delivering a key event first — one press and the viewer is thrown out of the app.
 * In TV mode we keep one extra history entry (same URL) on top of the page: a Back that reaches the history is
 * caught in `popstate`, handled like the Back key (close a sheet, leave full screen, return to the TV) and the
 * guard entry is put back. Outside TV mode the browser's Back button is left alone.
 */

const GUARD_KEY = 'chiquinhatvBackGuard';
/** A Back key event handled this recently also explains the popstate that may follow it. */
const KEY_ECHO_MS = 600;

function isGuarded(state: unknown): boolean {
  return (
    typeof state === 'object' && state !== null && (state as Record<string, unknown>)[GUARD_KEY] === true
  );
}

function withGuard(state: unknown): Record<string, unknown> {
  const base = typeof state === 'object' && state !== null ? (state as Record<string, unknown>) : {};
  return { ...base, [GUARD_KEY]: true };
}

export interface BackGuard {
  enable(): void;
  disable(): void;
  /** Tell the guard that a Back key event was just handled (so a following popstate is not handled twice). */
  noteKeyBack(): void;
}

export function createBackGuard(onBack: () => void): BackGuard {
  let enabled = false;
  let lastKeyBack = 0;
  /** Set while we step back over our own guard entry (TV mode switched off). */
  let unwinding: string | null = null;

  const push = () => {
    try {
      history.pushState(withGuard(history.state), '', location.href);
    } catch {}
  };

  window.addEventListener('popstate', (e) => {
    if (unwinding !== null) {
      // Back on the entry under the guard: keep the address the app had (?canal=… may have changed since).
      const href = unwinding;
      unwinding = null;
      try {
        if (href !== location.href) history.replaceState(history.state, '', href);
      } catch {}
      return;
    }
    if (!enabled || isGuarded(e.state)) return;
    if (Date.now() - lastKeyBack > KEY_ECHO_MS) onBack();
    push();
  });

  return {
    enable() {
      if (enabled) return;
      enabled = true;
      // After a reload the guard entry is still the current one: do not stack another.
      if (!isGuarded(history.state)) push();
    },
    disable() {
      if (!enabled) return;
      enabled = false;
      if (isGuarded(history.state)) {
        const href = location.href;
        unwinding = href;
        try {
          history.back();
        } catch {
          unwinding = null;
        }
        // If the browser refused to go back, stop waiting for that popstate.
        setTimeout(() => {
          if (unwinding === href) unwinding = null;
        }, 1500);
      }
    },
    noteKeyBack() {
      lastKeyBack = Date.now();
    },
  };
}
