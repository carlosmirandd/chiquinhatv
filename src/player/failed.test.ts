import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FailedVideos } from './failed';

const KEY = 'chiquinhatv:failed:v1';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    writes: 0,
    getItem(k: string) {
      return data.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      this.writes++;
      data.set(k, v);
    },
    removeItem(k: string) {
      data.delete(k);
    },
  };
}

let ls: ReturnType<typeof memoryStorage>;
beforeEach(() => {
  ls = memoryStorage();
  vi.stubGlobal('localStorage', ls);
});
afterEach(() => vi.unstubAllGlobals());

describe('FailedVideos', () => {
  it('remembers embedding errors for a week (saved) and transient ones for the session (not saved)', () => {
    let now = 1_000_000;
    const failed = new FailedVideos(() => now);
    failed.add('removed0001', true);
    failed.add('transient01', false);
    expect(failed.asSet().has('removed0001')).toBe(true);
    expect(failed.asSet().has('transient01')).toBe(true);
    expect(Object.keys(JSON.parse(ls.data.get(KEY)!) as object)).toEqual(['removed0001']);
    now += 8 * 86_400_000;
    expect(new FailedVideos(() => now).size).toBe(0);
  });

  it('drops saved expiries further away than a week (left by a ?t= preview of a future date)', () => {
    const now = 1_000_000;
    ls.data.set(
      KEY,
      JSON.stringify({
        real0000001: now + 3 * 86_400_000,
        // Saved a moment ago with the corrected clock, read back by a device clock 10 min behind.
        skewed00001: now + 7 * 86_400_000 + 10 * 60_000,
        preview0001: now + 400 * 86_400_000,
        junk0000001: 'x',
      }),
    );
    expect([...new FailedVideos(() => now).asSet()]).toEqual(['real0000001', 'skewed00001']);
  });

  it('lets entries expire from the scheduler snapshot too, not only from has()', () => {
    let now = 1_000_000;
    const failed = new FailedVideos(() => now);
    failed.add('transient01', false);
    expect(failed.asSet().has('transient01')).toBe(true);
    const version = failed.version;

    now += 31 * 60_000;
    expect(failed.has('transient01')).toBe(false);
    expect(failed.asSet().has('transient01')).toBe(false);
    expect(failed.size).toBe(0);
    // Memoizing callers see the change.
    expect(failed.version).toBeGreaterThan(version);
  });

  it('expires each entry at its own time and keeps the snapshot stable in between', () => {
    let now = 1_000_000;
    const failed = new FailedVideos(() => now);
    failed.add('transient01', false);
    now += 10 * 60_000;
    failed.add('transient02', false);
    const snapshot = failed.asSet();
    now += 5 * 60_000;
    expect(failed.asSet()).toBe(snapshot);
    now += 16 * 60_000; // the first one is 31 min old, the second 21 min
    expect([...failed.asSet()]).toEqual(['transient02']);
    now += 10 * 60_000;
    expect(failed.size).toBe(0);
  });
});
