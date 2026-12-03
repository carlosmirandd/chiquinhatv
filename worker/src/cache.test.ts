import { describe, expect, it } from 'vitest';
import { JsonCache, MemoryCache } from './cache';

/** Cache API stand-in shared by several "isolates" (the real one is per data center). */
function fakeEdge(): Cache {
  const store = new Map<string, Response>();
  return {
    async match(request: RequestInfo | URL) {
      const res = store.get(new Request(request).url);
      return res?.clone();
    },
    async put(request: RequestInfo | URL, response: Response) {
      store.set(new Request(request).url, response.clone());
    },
    async delete(request: RequestInfo | URL) {
      return store.delete(new Request(request).url);
    },
  } as unknown as Cache;
}

const ORIGIN = 'https://chiquinhatv.example.com';

describe('JsonCache', () => {
  it('reads the edge copy when the memory layer misses, and keeps it in memory', async () => {
    const edge = fakeEdge();
    await new JsonCache(ORIGIN, new MemoryCache(), edge).put('k', { a: 1 }, 60);
    const memory = new MemoryCache<unknown>();
    const other = new JsonCache(ORIGIN, memory, edge);
    expect(await other.get('k')).toEqual({ a: 1 });
    expect(memory.get('k')).toEqual({ a: 1 });
  });

  it('shares the hourly report counter between isolates instead of letting each count on its own', async () => {
    // Two isolates of the same data center: separate memory, one Cache API.
    const edge = fakeEdge();
    const isolates = [
      new JsonCache(ORIGIN, new MemoryCache(), edge),
      new JsonCache(ORIGIN, new MemoryCache(), edge),
    ];
    const cap = 5;
    let accepted = 0;
    for (let i = 0; i < 20; i++) {
      const cache = isolates[i % 2] as JsonCache;
      const count = await cache.getCount('rl:report:x:1');
      if (count >= cap) continue;
      await cache.put('rl:report:x:1', count + 1, 3600);
      accepted++;
    }
    expect(accepted).toBe(cap);
  });

  it('counts from memory when there is no edge cache (workers.dev)', async () => {
    const cache = new JsonCache(ORIGIN, new MemoryCache(), null);
    expect(await cache.getCount('c')).toBe(0);
    await cache.put('c', 3, 60);
    expect(await cache.getCount('c')).toBe(3);
  });

  it('ignores counters that are not numbers', async () => {
    const cache = new JsonCache(ORIGIN, new MemoryCache(), fakeEdge());
    await cache.put('c', 'many', 60);
    expect(await cache.getCount('c')).toBe(0);
  });
});
