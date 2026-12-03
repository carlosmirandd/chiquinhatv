/**
 * "Apagar meus dados": the app keeps everything on the device, under keys that start with `chiquinhatv:`
 * (preferences, the viewer's channels, learned durations, kids settings, reminders, TV prefs, clock offset).
 * DOM-free so it can be unit-tested with a fake Storage.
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

/** App version injected by Vite (`define` in vite.config.ts); "dev" when running outside a Vite build. */
declare const __APP_VERSION__: string | undefined;

export function appVersion(): string {
  return typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : 'dev';
}
