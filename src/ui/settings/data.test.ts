import { describe, expect, it } from 'vitest';
import { appKeys, appVersion, eraseAppKeys } from './data';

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
