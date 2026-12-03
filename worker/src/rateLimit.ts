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

const HEXTET_RE = /^[0-9a-f]{1,4}$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** The 8 hextets of an IPv6 address (`::`, embedded IPv4 and zone ids handled), or null when it is not one. */
function ipv6Hextets(ip: string): number[] | null {
  const raw = ip.trim().toLowerCase().replace(/%.*$/, '');
  if (!raw.includes(':')) return null;
  const halves = raw.split('::');
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (!part) return [];
    const out: number[] = [];
    const groups = part.split(':');
    for (const [i, group] of groups.entries()) {
      const v4 = i === groups.length - 1 ? IPV4_RE.exec(group) : null;
      if (v4) {
        const bytes = v4.slice(1).map(Number);
        if (bytes.some((b) => b > 255)) return null;
        const [a = 0, b = 0, c = 0, d = 0] = bytes;
        out.push((a << 8) | b, (c << 8) | d);
      } else if (HEXTET_RE.test(group)) {
        out.push(parseInt(group, 16));
      } else {
        return null;
      }
    }
    return out;
  };
  const head = parse(halves[0] ?? '');
  const tail = halves.length === 2 ? parse(halves[1] ?? '') : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  return missing >= 1 ? [...head, ...Array<number>(missing).fill(0), ...tail] : null;
}

/** `2001:db8:1:2::/64` for any address of that /64 (`bits` is rounded down to whole hextets), or null. */
export function ipv6Prefix(ip: string, bits = 64): string | null {
  const hextets = ipv6Hextets(ip);
  if (!hextets) return null;
  const keep = Math.max(1, Math.min(8, Math.floor(bits / 16)));
  return `${hextets
    .slice(0, keep)
    .map((h) => h.toString(16))
    .join(':')}::/${keep * 16}`;
}

/**
 * Who a rate limit counts: the IPv4 address, or the /64 of an IPv6 address. Every IPv6 subscriber gets at least a /64
 * (2^64 addresses), so counting single addresses would let one client rotate past every limit. IPv4-mapped
 * addresses (`::ffff:a.b.c.d`) count as the IPv4 client.
 */
export function rateLimitSubject(ip: string): string {
  const hextets = ipv6Hextets(ip);
  if (!hextets) return ip.trim();
  if (hextets.slice(0, 5).every((h) => h === 0) && hextets[5] === 0xffff) {
    const [hi = 0, lo = 0] = hextets.slice(6);
    return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.');
  }
  return ipv6Prefix(ip, 64) ?? ip.trim();
}

/**
 * Stable, non-reversible rate-limit key: SHA-256 of a secret salt, the scope and the client (see `rateLimitSubject`),
 * truncated. The salt is a Worker secret, so the hash cannot be brute-forced back into an IPv4 address.
 */
export async function clientKey(ip: string, scope: string, salt: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}\u0000${scope}\u0000${ip}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}
