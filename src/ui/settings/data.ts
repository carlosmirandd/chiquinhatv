/**
 * "Apagar meus dados": the app keeps everything on the device, under keys that start with `chiquinhatv:`
 * (preferences, the viewer's channels, learned durations, kids settings, reminders, TV prefs, clock offset).
 * DOM-free so it can be unit-tested with a fake Storage (and a fake BroadcastChannel).
 */

/** Prefix of every localStorage / sessionStorage key written by the app. */
export const APP_KEY_PREFIX = 'chiquinhatv:';

type KeyedStorage = Pick<Storage, 'length' | 'key'>;
type WritableStorage = KeyedStorage & Pick<Storage, 'removeItem'>;

/** Keys of a storage area that belong to the app (other sites' or tools' keys on the same origin are left alone). */
export function appKeys(storage: KeyedStorage): string[] {
  const out: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null && key.startsWith(APP_KEY_PREFIX)) out.push(key);
  }
  return out;
}

/** Remove the app's keys from each storage area. Keys are collected first, since removing shifts the indexes. */
export function eraseAppKeys(...storages: WritableStorage[]): number {
  let removed = 0;
  for (const storage of storages) {
    for (const key of appKeys(storage)) {
      storage.removeItem(key);
      removed++;
    }
  }
  return removed;
}

// ---------------------------------------------------------------------------------------------------------------
// Erase in every open window
//
// Other windows of the app (a browser tab, the installed PWA, the kids app) keep the old data in memory and would
// write it back with their next change. The erasing window announces the erase twice — on a BroadcastChannel and
// with a storage marker (old browsers) — and every other window stops writing and reloads (settings/erase.ts).
// Only the announcement counts: a key being removed is not a signal, since the windows that are reloading remove keys
// too, and that must not set off another erase in a window that has just started fresh.

/** Set (and removed right away) by the erasing window: the 'storage' event it fires is the signal. */
export const ERASE_SIGNAL_KEY = `${APP_KEY_PREFIX}erased`;
/** BroadcastChannel name shared by every window of the app. */
export const ERASE_CHANNEL = 'chiquinhatv';

const ERASE_MESSAGE = { type: 'erased' } as const;

/** The part of a BroadcastChannel used here (a fake in tests). */
export interface EraseChannel {
  postMessage(data: unknown): void;
  close(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
}
export type OpenEraseChannel = () => EraseChannel | null;

/** A BroadcastChannel, or null where the browser has none (old TV browsers). */
export const openBroadcastChannel: OpenEraseChannel = () => {
  try {
    return typeof BroadcastChannel === 'function'
      ? (new BroadcastChannel(ERASE_CHANNEL) as unknown as EraseChannel)
      : null;
  } catch {
    return null;
  }
};

interface StorageEventLike {
  key: string | null;
  newValue: string | null;
}

/** A 'storage' event from another window announcing an erase. */
export function isEraseStorageEvent(e: StorageEventLike): boolean {
  return e.key === ERASE_SIGNAL_KEY && e.newValue !== null;
}

function isEraseMessage(data: unknown): boolean {
  return !!data && typeof data === 'object' && (data as { type?: unknown }).type === ERASE_MESSAGE.type;
}

/** Tell the app's other open windows that its data was just erased. */
export function announceErase(
  local: Pick<Storage, 'setItem' | 'removeItem'>,
  open: OpenEraseChannel = openBroadcastChannel,
): void {
  const channel = open();
  if (channel) {
    try {
      channel.postMessage(ERASE_MESSAGE);
    } catch {}
    // Already posted messages are still delivered after close().
    channel.close();
  }
  try {
    local.setItem(ERASE_SIGNAL_KEY, String(Date.now()));
  } catch {}
  try {
    local.removeItem(ERASE_SIGNAL_KEY);
  } catch {}
}

interface StorageEventSource {
  addEventListener(type: 'storage', listener: (e: StorageEventLike) => void): void;
  removeEventListener(type: 'storage', listener: (e: StorageEventLike) => void): void;
}

/**
 * Run `onErase` once when another window of the app announces an erase (whichever signal arrives first), then stop
 * listening. Returns a function that stops listening.
 */
export function onEraseElsewhere(
  win: StorageEventSource,
  onErase: () => void,
  open: OpenEraseChannel = openBroadcastChannel,
): () => void {
  let done = false;
  const channel = open();
  const onStorage = (e: StorageEventLike) => {
    if (isEraseStorageEvent(e)) fire();
  };
  const stop = () => {
    win.removeEventListener('storage', onStorage);
    if (channel) {
      channel.onmessage = null;
      channel.close();
    }
  };
  function fire(): void {
    if (done) return;
    done = true;
    stop();
    onErase();
  }
  win.addEventListener('storage', onStorage);
  if (channel) {
    channel.onmessage = (e) => {
      if (isEraseMessage(e.data)) fire();
    };
  }
  return stop;
}

/** App version injected by Vite (`define` in vite.config.ts); "dev" when running outside a Vite build. */
declare const __APP_VERSION__: string | undefined;

export function appVersion(): string {
  return typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : 'dev';
}
