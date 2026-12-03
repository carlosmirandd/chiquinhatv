import { describe, expect, it, vi } from 'vitest';
import {
  announceErase,
  appKeys,
  appVersion,
  ERASE_SIGNAL_KEY,
  eraseAppKeys,
  isEraseStorageEvent,
  onEraseElsewhere,
  type EraseChannel,
} from './data';

/** Minimal in-memory Storage. */
function fakeStorage(entries: Record<string, string>): Storage {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

describe('erase my data', () => {
  it('finds only the app keys', () => {
    const s = fakeStorage({ 'chiquinhatv:prefs:v1': '{}', 'chiquinhatv:kids:usage': '1', other: 'x', 'chiquinhatvx': 'y' });
    expect(appKeys(s).sort()).toEqual(['chiquinhatv:kids:usage', 'chiquinhatv:prefs:v1']);
  });

  it('removes every app key from every storage, keeping the rest', () => {
    const local = fakeStorage({
      'chiquinhatv:prefs:v1': '{}',
      'chiquinhatv:user-channels:v1': '[]',
      'chiquinhatv:reminders:x': '1',
      'chiquinhatv:tv:keys': '1',
      'vite-something': 'keep',
    });
    const session = fakeStorage({ 'chiquinhatv:clock': '{"offset":0}', other: 'keep' });
    expect(eraseAppKeys(local, session)).toBe(5);
    expect(appKeys(local)).toEqual([]);
    expect(appKeys(session)).toEqual([]);
    expect(local.getItem('vite-something')).toBe('keep');
    expect(session.getItem('other')).toBe('keep');
  });

  it('is a no-op on an empty storage', () => {
    expect(eraseAppKeys(fakeStorage({}))).toBe(0);
  });

  it('exposes the package version (or "dev")', () => {
    expect(appVersion()).toMatch(/^(dev|\d+\.\d+\.\d+.*)$/);
  });
});

/** Every BroadcastChannel of one origin, in memory: a message reaches every other open channel. */
function fakeBus() {
  const open = new Set<EraseChannel>();
  const opener = (): EraseChannel => {
    const channel: EraseChannel = {
      onmessage: null,
      postMessage(data: unknown) {
        for (const other of open) if (other !== channel) other.onmessage?.({ data });
      },
      close() {
        open.delete(channel);
      },
    };
    open.add(channel);
    return channel;
  };
  return { opener, open };
}

/** A window: its 'storage' listeners, and the events another window's writes would fire there. */
interface StorageEventLike {
  key: string | null;
  newValue: string | null;
}

function fakeWindow() {
  const listeners = new Set<(e: StorageEventLike) => void>();
  return {
    addEventListener: (_type: 'storage', fn: (e: StorageEventLike) => void) => void listeners.add(fn),
    removeEventListener: (_type: 'storage', fn: (e: StorageEventLike) => void) => void listeners.delete(fn),
    fire: (e: StorageEventLike) => [...listeners].forEach((fn) => fn(e)),
    get count() {
      return listeners.size;
    },
  };
}

describe('erase in one window reaches the others', () => {
  it('announces the erase on the channel and with a storage marker it does not leave behind', () => {
    const bus = fakeBus();
    const other = bus.opener();
    const received: unknown[] = [];
    other.onmessage = (e) => received.push(e.data);
    const writes: [string, string | null][] = [];
    const local = {
      setItem: (k: string, v: string) => void writes.push([k, v]),
      removeItem: (k: string) => void writes.push([k, null]),
    };
    announceErase(local, bus.opener);
    expect(received).toEqual([{ type: 'erased' }]);
    expect(writes.map(([k]) => k)).toEqual([ERASE_SIGNAL_KEY, ERASE_SIGNAL_KEY]);
    expect(writes[0]![1]).not.toBeNull();
    expect(writes[1]![1]).toBeNull();
    // The sending channel is closed again; the listener stays.
    expect(bus.open.size).toBe(1);
  });

  it('works without BroadcastChannel (old TV browsers): the storage marker is enough', () => {
    const local = { setItem: vi.fn(), removeItem: vi.fn() };
    expect(() => announceErase(local, () => null)).not.toThrow();
    expect(local.setItem).toHaveBeenCalledWith(ERASE_SIGNAL_KEY, expect.any(String));
  });

  it('recognises only the erase marker being set, not ordinary writes or removals', () => {
    expect(isEraseStorageEvent({ key: ERASE_SIGNAL_KEY, newValue: '1733220000000' })).toBe(true);
    expect(isEraseStorageEvent({ key: ERASE_SIGNAL_KEY, newValue: null })).toBe(false);
    // A window being wiped (or reloading) removes keys: that must not set off another erase elsewhere.
    expect(isEraseStorageEvent({ key: 'chiquinhatv:prefs:v1', newValue: null })).toBe(false);
    expect(isEraseStorageEvent({ key: 'chiquinhatv:prefs:v1', newValue: '{}' })).toBe(false);
    expect(isEraseStorageEvent({ key: null, newValue: null })).toBe(false);
  });

  it('runs the handler once in the other window, whichever signal arrives first', () => {
    const bus = fakeBus();
    const win = fakeWindow();
    const onErase = vi.fn();
    onEraseElsewhere(win, onErase, bus.opener);
    win.fire({ key: 'chiquinhatv:prefs:v1', newValue: '{"muted":false}' });
    expect(onErase).not.toHaveBeenCalled();

    announceErase(
      {
        setItem: (k, v) => win.fire({ key: k, newValue: v }),
        removeItem: (k) => win.fire({ key: k, newValue: null }),
      },
      bus.opener,
    );
    expect(onErase).toHaveBeenCalledTimes(1);
    // It stopped listening.
    expect(win.count).toBe(0);
    expect(bus.open.size).toBe(0);
  });

  it('can stop listening', () => {
    const bus = fakeBus();
    const win = fakeWindow();
    const onErase = vi.fn();
    const stop = onEraseElsewhere(win, onErase, bus.opener);
    stop();
    announceErase({ setItem: (k, v) => win.fire({ key: k, newValue: v }), removeItem: () => {} }, bus.opener);
    expect(onErase).not.toHaveBeenCalled();
  });

  it('ignores unrelated channel messages', () => {
    const bus = fakeBus();
    const onErase = vi.fn();
    onEraseElsewhere(fakeWindow(), onErase, bus.opener);
    const sender = bus.opener();
    sender.postMessage({ type: 'hello' });
    sender.postMessage('erased');
    expect(onErase).not.toHaveBeenCalled();
  });
});
