/**
 * Two-level JSON cache for YouTube answers:
 * 1. a small in-isolate LRU (instant, survives while the isolate is warm);
 * 2. the Cloudflare Cache API (shared by the isolates of a data center).
 *
 * The Cache API only works when the Worker runs on a custom domain or route; on `*.workers.dev` its calls are
 * no-ops, and the LRU is what still saves quota. Cached bodies never contain CORS headers: those are added per
 * request, because the same entry is served to every allowed origin.
 */

interface Entry<T> {
  value: T;
  expiresAt: number;
}

/** Bounded LRU with per-entry TTL (Map iteration order = recency). */
export class MemoryCache<T> {
  private readonly entries = new Map<string, Entry<T>>();

  constructor(private readonly maxEntries = 300) {}

  get size(): number {
    return this.entries.size;
  }

  get(key: string, now = Date.now()): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    if (entry.expiresAt <= now) return undefined;
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number, now = Date.now()): void {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: now + ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }
}

const EXPIRES_HEADER = 'X-Chiquinhatv-Expires';

export class JsonCache {
  constructor(
    /** Origin of the current request: Cache API keys must be URLs of the Worker's own host. */
    private readonly origin: string,
    private readonly memory: MemoryCache<unknown>,
    private readonly edge: Cache | null,
  ) {}

  private request(key: string): Request {
    return new Request(`${this.origin}/__cache/${encodeURIComponent(key)}`);
  }

  async get<T>(key: string): Promise<T | undefined> {
    const hit = this.memory.get(key) as T | undefined;
    if (hit !== undefined || !this.edge) return hit;
    try {
      const res = await this.edge.match(this.request(key));
      if (!res) return undefined;
      const value = (await res.json()) as T;
      const expiresAt = Number(res.headers.get(EXPIRES_HEADER));
      const ttl = Number.isFinite(expiresAt) ? expiresAt - Date.now() : 0;
      if (ttl > 0) this.memory.set(key, value, ttl);
      return value;
    } catch {
      return undefined;
    }
  }

  async put(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    this.memory.set(key, value, ttlSeconds * 1000);
    if (!this.edge) return;
    try {
      await this.edge.put(
        this.request(key),
        new Response(JSON.stringify(value), {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': `public, max-age=${ttlSeconds}`,
            [EXPIRES_HEADER]: String(Date.now() + ttlSeconds * 1000),
          },
        }),
      );
    } catch {
      // A cache write failure must never fail the request.
    }
  }

  /**
   * Small integer counter for the persistent hourly report limit (the TTL bounds it to its window). Unlike `get`, it
   * always reads the shared edge copy too and keeps the larger value: another isolate may have counted since this
   * one last did, and writing back a stale memory value would lower the shared count.
   */
  async getCount(key: string): Promise<number> {
    const asCount = (value: unknown): number =>
      typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
    let count = asCount(this.memory.get(key));
    if (this.edge) {
      try {
        const res = await this.edge.match(this.request(key));
        if (res) count = Math.max(count, asCount(await res.json()));
      } catch {
        // An unreadable edge entry counts as zero; the memory value still applies.
      }
    }
    return count;
  }
}
