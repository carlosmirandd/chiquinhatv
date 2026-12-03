import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, createStore } from './store';

const KEY = 'chiquinhatv:prefs:v1';

let data: Map<string, string>;
/** 'storage' listeners, one per createAppStore() (= one per open window in these tests). */
let storageListeners: ((e: { key: string | null; newValue: string | null }) => void)[];

beforeEach(() => {
  vi.useFakeTimers();
  data = new Map();
  storageListeners = [];
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  });
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: (e: { key: string | null; newValue: string | null }) => void) => {
      if (type === 'storage') storageListeners.push(fn);
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const stored = () => JSON.parse(data.get(KEY) ?? '{}') as Record<string, unknown>;
/** The browser tells window `index` that another window wrote the prefs. */
const notify = (index: number) => storageListeners[index]!({ key: KEY, newValue: data.get(KEY) ?? null });

describe('createStore', () => {
  it('notifies only real changes', () => {
    const onChange = vi.fn();
    const store = createStore({ a: 1, list: [1] }, onChange);
    store.set({ a: 1, list: [1] });
    expect(onChange).not.toHaveBeenCalled();
    store.set({ list: [1, 2] });
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('createAppStore persistence across windows', () => {
  it('writes only the keys this window changed, so a stale window does not undo another one', async () => {
    const tab = createAppStore();
    const pwa = createAppStore();
    tab.set({ favorites: ['ch-105'] });
    await vi.advanceTimersByTimeAsync(200);
    expect(stored().favorites).toEqual(['ch-105']);

    // The PWA window still holds the old favourites in memory; muting there must not write them back.
    pwa.set({ muted: false });
    await vi.advanceTimersByTimeAsync(200);
    expect(stored()).toMatchObject({ favorites: ['ch-105'], muted: false });

    const next = createAppStore();
    expect(next.get().favorites).toEqual(['ch-105']);
    expect(next.get().muted).toBe(false);
  });

  it('takes shared data (favourites, reminders, bedtime, kids settings…) from the other window', async () => {
    const tab = createAppStore();
    const pwa = createAppStore();
    tab.set({ favorites: ['ch-105'], bedtime: { ...tab.get().bedtime, enabled: true }, theme: 'dark' });
    await vi.advanceTimersByTimeAsync(200);
    notify(1);
    expect(pwa.get().favorites).toEqual(['ch-105']);
    expect(pwa.get().bedtime.enabled).toBe(true);
    expect(pwa.get().theme).toBe('dark');

    // Building on it keeps both changes.
    pwa.set((s) => ({ favorites: [...s.favorites, 'ch-200'] }));
    await vi.advanceTimersByTimeAsync(200);
    expect(stored().favorites).toEqual(['ch-105', 'ch-200']);
  });

  it('keeps per-window state (channel, sound, modes) its own, and does not write it back', async () => {
    const tab = createAppStore();
    const pwa = createAppStore();
    pwa.set({ channelId: 'kids-1' });
    await vi.advanceTimersByTimeAsync(200);
    tab.set({ channelId: 'news-2', muted: false, kids: true });
    await vi.advanceTimersByTimeAsync(200);
    notify(1);
    expect(pwa.get().channelId).toBe('kids-1');
    expect(pwa.get().muted).toBe(true);
    expect(pwa.get().kids).toBe(false);

    // A later change in the PWA window writes that change only.
    pwa.set({ captions: true });
    await vi.advanceTimersByTimeAsync(200);
    expect(stored()).toMatchObject({ channelId: 'news-2', muted: false, kids: true, captions: true });
  });

  it('does not let a remote write drop a change of this window that is not saved yet', async () => {
    const tab = createAppStore();
    const pwa = createAppStore();
    tab.set({ theme: 'dark' });
    await vi.advanceTimersByTimeAsync(200);
    pwa.set({ theme: 'light' });
    notify(1);
    expect(pwa.get().theme).toBe('light');
    await vi.advanceTimersByTimeAsync(200);
    expect(stored().theme).toBe('light');
  });

  it('ignores other keys, erased prefs and malformed data', async () => {
    const pwa = createAppStore();
    pwa.set({ favorites: ['ch-1'] });
    await vi.advanceTimersByTimeAsync(200);
    storageListeners[0]!({ key: 'chiquinhatv:user-channels', newValue: '{"favorites":["x"]}' });
    storageListeners[0]!({ key: KEY, newValue: null });
    storageListeners[0]!({ key: KEY, newValue: '{not json' });
    storageListeners[0]!({ key: null, newValue: null });
    expect(pwa.get().favorites).toEqual(['ch-1']);
  });
});

describe('single-key shortcuts preference', () => {
  it('is on by default, saved, and follows the other windows', async () => {
    const tab = createAppStore();
    const pwa = createAppStore();
    expect(tab.get().singleKeyShortcuts).toBe(true);
    tab.set({ singleKeyShortcuts: false });
    await vi.advanceTimersByTimeAsync(200);
    expect(stored().singleKeyShortcuts).toBe(false);
    notify(1);
    expect(pwa.get().singleKeyShortcuts).toBe(false);
    expect(createAppStore().get().singleKeyShortcuts).toBe(false);
  });
});

describe('after "Apagar meus dados" (stopPersistence)', () => {
  // The switch is module state: each test gets a fresh copy of the module.
  const fresh = async () => {
    vi.resetModules();
    return import('./store');
  };

  it('writes nothing back: no pending or later preference save, no module data', async () => {
    const mod = await fresh();
    const pwa = mod.createAppStore();
    pwa.set({ favorites: ['ch-1'] }); // pending (debounced) save
    data.clear(); // another window erased everything
    mod.stopPersistence();
    await vi.advanceTimersByTimeAsync(200);
    pwa.set({ channelId: 'news-2', recent: ['news-2'] });
    await vi.advanceTimersByTimeAsync(200);
    mod.storage.write('chiquinhatv:kids:screen-time', { day: 'x', seconds: 10 });
    expect([...data.keys()]).toEqual([]);
    expect(mod.persistenceStopped()).toBe(true);
  });

  it('persists normally until then', async () => {
    const mod = await fresh();
    expect(mod.persistenceStopped()).toBe(false);
    mod.storage.write('chiquinhatv:x', 1);
    expect(data.get('chiquinhatv:x')).toBe('1');
  });
});
