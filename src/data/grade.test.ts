import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus, type AppEvents } from '../state/events';
import type { Channel, Grade } from '../types';
import { GradeService } from './grade';

function channel(id: string, number: number): Channel {
  return {
    id,
    number,
    name: id,
    category: 'kids',
    timezone: 'America/Sao_Paulo',
    fallback: 'p',
    schedule: {},
  } as unknown as Channel;
}

function grade(generatedAt: string, channels: Channel[]): Grade {
  return { version: 1, generatedAt, categories: [], programs: {}, channels };
}

const MONDAY = grade('2026-11-30T10:05:00.000Z', [channel('a', 101), channel('b', 102)]);
const NEXT_MONDAY = grade('2026-12-07T10:05:00.000Z', [
  channel('a', 101),
  channel('b', 102),
  channel('c', 103),
]);

/** What the host serves for grade.json: a grade, an HTTP status, or 'down'. */
let served: Grade | number | 'down';
let requests: { url: string; init?: RequestInit }[];
let mono = 0;

beforeEach(() => {
  served = MONDAY;
  requests = [];
  mono = 1_000;
  vi.spyOn(performance, 'now').mockImplementation(() => mono);
  vi.stubGlobal('location', { href: 'https://tv.example.test/kids/' });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    requests.push({ url, init });
    if (served === 'down') throw new TypeError('Failed to fetch');
    if (typeof served === 'number') return new Response('nope', { status: served });
    return new Response(JSON.stringify(served), { status: 200 });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function loaded() {
  const bus = new EventBus<AppEvents>();
  const changes: Grade[] = [];
  bus.on('grade:changed', ({ grade }) => void changes.push(grade));
  const service = new GradeService(bus);
  await service.load();
  return { service, changes };
}

describe('GradeService.refresh', () => {
  it('swaps in a newer grade.json (a deploy while the tab stayed open) and announces it', async () => {
    const { service, changes } = await loaded();
    expect(service.channels().map((c) => c.id)).toEqual(['a', 'b']);
    served = NEXT_MONDAY;
    expect(await service.refresh()).toBe(true);
    expect(service.channels().map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(service.grade.generatedAt).toBe(NEXT_MONDAY.generatedAt);
    expect(changes).toHaveLength(2);
    // Same URL as the first load (app root, also from /kids/), revalidated with the server.
    expect(requests.at(-1)!.url).toBe('https://tv.example.test/grade.json');
    expect(requests.at(-1)!.init?.cache).toBe('no-cache');
  });

  it('keeps the current grade when nothing changed, and never goes back to an older copy', async () => {
    const { service, changes } = await loaded();
    expect(await service.refresh()).toBe(false);
    served = NEXT_MONDAY;
    await service.refresh();
    // A stale cached copy (the service worker's fallback on a slow link) must not undo the update.
    served = MONDAY;
    expect(await service.refresh()).toBe(false);
    expect(service.grade.generatedAt).toBe(NEXT_MONDAY.generatedAt);
    expect(changes).toHaveLength(2);
  });

  it('keeps the current grade when the refresh fails', async () => {
    const { service, changes } = await loaded();
    for (const failure of ['down', 503, 404] as const) {
      served = failure;
      expect(await service.refresh()).toBe(false);
    }
    served = { nonsense: true } as unknown as Grade;
    expect(await service.refresh()).toBe(false);
    expect(service.grade.generatedAt).toBe(MONDAY.generatedAt);
    expect(service.channels()).toHaveLength(2);
    expect(changes).toHaveLength(1);
  });

  it('keeps the viewer channels merged in after a refresh', async () => {
    const { service } = await loaded();
    service.setUserContent({ channels: [channel('mine-1', 901)], programs: {} });
    served = NEXT_MONDAY;
    await service.refresh();
    expect(service.channels().map((c) => c.id)).toEqual(['a', 'b', 'c', 'mine-1']);
    expect(service.category('mine')).toBeDefined();
  });

  it('does nothing before the first load, and honours a minimum gap between checks', async () => {
    const service = new GradeService(new EventBus<AppEvents>());
    expect(await service.refresh()).toBe(false);
    expect(requests).toHaveLength(0);

    await service.load();
    mono += 10 * 60_000;
    expect(await service.refresh({ minGap: 30 * 60_000 })).toBe(false);
    expect(requests).toHaveLength(1);
    mono += 25 * 60_000;
    served = NEXT_MONDAY;
    expect(await service.refresh({ minGap: 30 * 60_000 })).toBe(true);
    expect(requests).toHaveLength(2);
  });

  it('shares a check already in flight', async () => {
    const { service } = await loaded();
    served = NEXT_MONDAY;
    const [a, b] = await Promise.all([service.refresh(), service.refresh()]);
    expect([a, b]).toEqual([true, true]);
    expect(requests).toHaveLength(2);
  });
});
