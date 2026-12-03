import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../app/context';
import type { BedtimeSettings, KidsSettings } from '../../state/store';
import { BedtimeController } from './bedtime';

const OVERRIDE_KEY = 'chiquinhatv:kids:bedtime-override';

let local: Map<string, string>;

beforeEach(() => {
  local = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  });
});

afterEach(() => vi.unstubAllGlobals());

const BEDTIME: BedtimeSettings = { enabled: true, windDownAt: '19:30', offAt: '20:30', wakeAt: '07:00', channelId: 'x' };

function controller(at: number, kidsSettings: Partial<KidsSettings> = {}) {
  const w = { now: at };
  const state = {
    kids: true,
    bedtime: BEDTIME,
    kidsSettings: { dailyLimitMin: 0, tapBetweenPrograms: false, transitionCues: true, timeZone: 'America/Sao_Paulo', ...kidsSettings },
  };
  const ctx = {
    store: { get: () => state },
    grade: { loaded: false },
  } as unknown as AppContext;
  return { w, bedtime: new BedtimeController(ctx, () => w.now) };
}

describe('BedtimeController', () => {
  const night = Date.parse('2026-12-03T21:00:00-03:00');

  it('follows the zone saved with the kids settings, not the device zone', () => {
    // 21:00 in São Paulo is 01:00 in Lisbon and 09:00 in Tokyo.
    expect(controller(night).bedtime.status().effective).toBe('off');
    expect(controller(night, { timeZone: 'Asia/Tokyo' }).bedtime.status().effective).toBe('day');
  });

  it('reads the pause from storage, so a pause or a resume in another window applies here too', () => {
    const here = controller(night).bedtime;
    const there = controller(night).bedtime;
    expect(here.status().effective).toBe('off');
    there.pause();
    expect(here.status().pausedUntil).not.toBeNull();
    expect(here.status().effective).toBe('day');
    there.resume();
    expect(local.has(OVERRIDE_KEY)).toBe(false);
    expect(here.status().effective).toBe('off');
  });

  it('a resume in another window ends a pause made here', () => {
    const here = controller(night).bedtime;
    const there = controller(night).bedtime;
    here.pause();
    expect(there.status().effective).toBe('day');
    there.resume();
    expect(here.status().effective).toBe('off');
  });

  it('keeps a pause in memory when storage does not work', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => undefined,
    });
    const { bedtime } = controller(night);
    bedtime.pause();
    expect(bedtime.status().effective).toBe('day');
    bedtime.resume();
    expect(bedtime.status().effective).toBe('off');
  });

  it('pauses until the next wake time on the kids clock', () => {
    const { bedtime } = controller(night);
    expect(bedtime.pause()).toBe(Date.parse('2026-12-04T07:00:00-03:00'));
  });
});
