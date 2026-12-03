/**
 * Rate limiting building blocks (pure, clock injected).
 *
 * In production the Worker prefers the Cloudflare Rate Limiting bindings declared in wrangler.toml (counters shared
 * by every isolate of a location). When a binding is not configured (or in `wrangler dev`), these in-memory token
 * buckets take over: best effort, since each isolate keeps its own buckets, but enough to stop a runaway client.
 * Keys are salted hashes of the client IP: the IP itself is never stored or logged.
 */

export interface BucketPolicy {
  /** Burst size. */
  capacity: number;
  /** Sustained rate. */
  refillPerSecond: number;
}

/** Per-IP policies (see worker/README.md for the reasoning). */
export const POLICIES = {
  /** Every API call: 120 per minute (generous: many Brazilian mobile users share one IP behind CGNAT). */
  api: { capacity: 120, refillPerSecond: 2 },
  /** Calls that miss the cache and spend YouTube quota: 20 per minute. */
  youtube: { capacity: 20, refillPerSecond: 20 / 60 },
  /** Problem reports: 5 per hour, no burst beyond that. */
  report: { capacity: 5, refillPerSecond: 5 / 3600 },
} as const satisfies Record<string, BucketPolicy>;

/** Hard hourly cap for reports, also enforced with a persistent per-location counter (Cache API). */
export const REPORTS_PER_HOUR = 5;
export const HOUR_MS = 3_600_000;

export interface RateDecision {
  ok: boolean;
  /** Seconds until the request would be allowed (0 when `ok`). */
  retryAfter: number;
}

/** Classic token bucket: starts full, refills continuously, never above `capacity`. */
export class TokenBucket {
  private tokens: number;
  private updatedAt: number;

  constructor(
    private readonly policy: BucketPolicy,
    now: number,
  ) {
    this.tokens = policy.capacity;
    this.updatedAt = now;
  }

  private refill(now: number): void {
    const elapsed = Math.max(0, now - this.updatedAt) / 1000;
    this.tokens = Math.min(this.policy.capacity, this.tokens + elapsed * this.policy.refillPerSecond);
    this.updatedAt = Math.max(this.updatedAt, now);
  }

  /** Tokens available at `now` (fractional). */
  available(now: number): number {
    this.refill(now);
    return this.tokens;
  }

  /** True when the bucket is back to full: an idle client that can be forgotten. */
  isFull(now: number): boolean {
    return this.available(now) >= this.policy.capacity;
  }

  take(now: number, cost = 1): RateDecision {
    this.refill(now);
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return { ok: true, retryAfter: 0 };
    }
    const missing = cost - this.tokens;
    const retryAfter =
      this.policy.refillPerSecond > 0 ? Math.ceil(missing / this.policy.refillPerSecond) : Infinity;
    return { ok: false, retryAfter: Math.max(1, retryAfter) };
  }
}

/** One token bucket per key, with a bounded number of keys (idle buckets are evicted first). */
export class MemoryRateLimiter {
  private readonly buckets = new Map<string, TokenBucket>();

  constructor(
    private readonly policy: BucketPolicy,
    private readonly maxKeys = 5000,
  ) {}

  get size(): number {
    return this.buckets.size;
  }

  take(key: string, now = Date.now(), cost = 1): RateDecision {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.buckets.size >= this.maxKeys) this.evict(now);
      bucket = new TokenBucket(this.policy, now);
      this.buckets.set(key, bucket);
    }
    return bucket.take(now, cost);
  }

  private evict(now: number): void {
    for (const [key, bucket] of this.buckets) if (bucket.isFull(now)) this.buckets.delete(key);
    // Still full of active clients: drop the oldest quarter (Map keeps insertion order).
    if (this.buckets.size >= this.maxKeys) {
      let drop = Math.ceil(this.maxKeys / 4);
      for (const key of this.buckets.keys()) {
        if (drop-- <= 0) break;
        this.buckets.delete(key);
      }
    }
  }
}

/** Index of the fixed window containing `now` (e.g. the current UTC hour for `HOUR_MS`). */
export function windowIndex(now: number, windowMs: number): number {
  return Math.floor(now / windowMs);
}

/** Seconds until the current fixed window ends. */
export function secondsToWindowEnd(now: number, windowMs: number): number {
  return Math.max(1, Math.ceil((windowMs - (now % windowMs)) / 1000));
}

/**
 * Stable, non-reversible rate-limit key: SHA-256 of a secret salt, the scope and the client IP, truncated.
 * The salt is a Worker secret, so the hash cannot be brute-forced back into an IPv4 address.
 */
export async function clientKey(ip: string, scope: string, salt: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}\u0000${scope}\u0000${ip}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}
