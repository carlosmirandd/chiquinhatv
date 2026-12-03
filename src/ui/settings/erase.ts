/**
 * "Apagar meus dados" in the browser: wipe, tell the app's other open windows, reload.
 *
 * Every open window of the app (a browser tab, the installed PWA, the kids app) holds the preferences in memory, and
 * modules save their own data on later changes or on pagehide. So after an erase:
 * - this window stops writing (stopPersistence), wipes, wipes again after the late writers, and reloads;
 * - the other windows hear about it (announceErase / onEraseElsewhere in data.ts), stop writing at once, drop their
 *   own session data and reload, so none of them can bring the erased data back.
 * The logic that can be tested without a browser lives in data.ts (see data.test.ts).
 */
import { stopPersistence } from '../../state/store';
import { announceErase, eraseAppKeys, onEraseElsewhere } from './data';

/** Delay before the erasing window reloads: the late writers (debounced saves, pagehide flushes) run first. */
const RELOAD_DELAY_MS = 300;

let erasing = false;

/** Same entry page (root or /kids/), without query or hash. */
function reloadFresh(): void {
  location.replace(location.pathname);
}

/**
 * Removes every `chiquinhatv:*` key, here and in the other open windows, and starts fresh. Late writers must not bring
 * data back: writes are stopped, and the keys are wiped again after the pagehide/visibilitychange handlers.
 */
export function eraseAndReload(): void {
  if (erasing) return;
  erasing = true;
  stopPersistence();
  const wipe = () => {
    try {
      eraseAppKeys(localStorage, sessionStorage);
    } catch {}
  };
  wipe();
  try {
    announceErase(localStorage);
  } catch {}
  window.addEventListener('pagehide', wipe);
  document.addEventListener('visibilitychange', wipe);
  setTimeout(() => {
    wipe();
    reloadFresh();
  }, RELOAD_DELAY_MS);
}

/**
 * Follow an erase made in another window: stop writing now, so nothing this window holds goes back to storage, drop
 * this tab's own session data (sessionStorage is per tab), and reload into the fresh state. The shared localStorage is
 * left to the erasing window, so a window that already restarted fresh never loses what it saved since.
 */
export function followEraseElsewhere(): () => void {
  return onEraseElsewhere(window, () => {
    if (erasing) return;
    erasing = true;
    stopPersistence();
    const wipeSession = () => {
      try {
        eraseAppKeys(sessionStorage);
      } catch {}
    };
    wipeSession();
    window.addEventListener('pagehide', wipeSession);
    reloadFresh();
  });
}
