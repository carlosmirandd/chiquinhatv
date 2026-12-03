import { describe, expect, it } from 'vitest';
import { MemoryCache } from './cache';
import {
  HOUR_MS,
  MemoryRateLimiter,
  POLICIES,
  TokenBucket,
  clientKey,
  ipv6Prefix,
  rateLimitSubject,
  secondsToWindowEnd,
  windowIndex,
} from './rateLimit';

describe('TokenBucket', () => {
  it('allows a burst up to capacity, then refuses with a retry delay', () => {
    const bucket = new TokenBucket({ capacity: 3, refillPerSecond: 1 }, 0);
    expect(bucket.take(0).ok).toBe(true);
    expect(bucket.take(0).ok).toBe(true);
    expect(bucket.take(0).ok).toBe(true);
    expect(bucket.take(0)).toEqual({ ok: false, retryAfter: 1 });
  });

  it('refills continuously but never above capacity', () => {
    const bucket = new TokenBucket({ capacity: 2, refillPerSecond: 0.5 }, 0);
    bucket.take(0);
    bucket.take(0);
    expect(bucket.take(1000).ok).toBe(false); // 0.5 token
    expect(bucket.take(2000).ok).toBe(true); // 1 token at t=2 s
    expect(bucket.available(60_000)).toBe(2);
    expect(bucket.isFull(60_000)).toBe(true);
  });

  it('does not refill when the clock goes backwards', () => {
    const bucket = new TokenBucket({ capacity: 1, refillPerSecond: 1 }, 10_000);
    bucket.take(10_000);
    expect(bucket.take(5_000).ok).toBe(false);
  });
});

describe('MemoryRateLimiter', () => {
  it('enforces 5 reports per hour per key', () => {
    const limiter = new MemoryRateLimiter(POLICIES.report);
    for (let i = 0; i < 5; i++) expect(limiter.take('ip-a', 1000 * i).ok).toBe(true);
    const sixth = limiter.take('ip-a', 5000);
    expect(sixth.ok).toBe(false);
    expect(sixth.retryAfter).toBeGreaterThan(700); // one token every 12 minutes
    expect(sixth.retryAfter).toBeLessThanOrEqual(720);
    // Another client is not affected.
    expect(limiter.take('ip-b', 5000).ok).toBe(true);
    // Twelve minutes later one more report fits.
    expect(limiter.take('ip-a', 5000 + 12 * 60_000).ok).toBe(true);
  });

  it('keeps the number of keys bounded, evicting idle clients first', () => {
    const limiter = new MemoryRateLimiter({ capacity: 2, refillPerSecond: 1 }, 4);
    limiter.take('busy', 0);
    limiter.take('busy', 0);
    for (const key of ['a', 'b', 'c']) limiter.take(key, 0);
    // At t=10 s every bucket has refilled (idle clients): adding a fifth key forgets them.
    limiter.take('e', 10_000);
    expect(limiter.size).toBe(1);
  });

  it('drops the oldest keys when every client is active', () => {
    const limiter = new MemoryRateLimiter({ capacity: 1, refillPerSecond: 0.001 }, 4);
    for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) limiter.take(key, 0);
    expect(limiter.size).toBeLessThanOrEqual(4);
    // The newest client still has its bucket (and its empty balance).
    expect(limiter.take('f', 0).ok).toBe(false);
  });
});

describe('fixed windows', () => {
  it('indexes hours and counts down to the next one', () => {
    expect(windowIndex(HOUR_MS * 5 + 10, HOUR_MS)).toBe(5);
    expect(secondsToWindowEnd(HOUR_MS * 5, HOUR_MS)).toBe(3600);
    expect(secondsToWindowEnd(HOUR_MS * 6 - 500, HOUR_MS)).toBe(1);
  });
});

describe('clientKey', () => {
  it('is a stable, salted hash that never contains the IP', async () => {
    const a = await clientKey('203.0.113.7', 'report', 'salt');
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).toBe(await clientKey('203.0.113.7', 'report', 'salt'));
    expect(a).not.toBe(await clientKey('203.0.113.7', 'api', 'salt'));
    expect(a).not.toBe(await clientKey('203.0.113.7', 'report', 'other-salt'));
    expect(a).not.toContain('203');
  });
});

describe('rateLimitSubject', () => {
  it('keeps IPv4 addresses as they are', () => {
    expect(rateLimitSubject('198.51.100.7')).toBe('198.51.100.7');
  });

  it('limits IPv6 clients by their /64, the block one subscriber controls', () => {
    const a = rateLimitSubject('2001:db8:1:2::1');
    expect(a).toBe('2001:db8:1:2::/64');
    expect(rateLimitSubject('2001:db8:1:2::ffff')).toBe(a);
    expect(rateLimitSubject('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(a);
    expect(rateLimitSubject('2001:0DB8:0001:0002:0000:0000:0000:0001')).toBe(a);
    expect(rateLimitSubject('2001:db8:1:3::1')).not.toBe(a);
  });

  it('expands every "::" position and drops zone ids', () => {
    expect(rateLimitSubject('::1')).toBe('0:0:0:0::/64');
    expect(rateLimitSubject('2001:db8::')).toBe('2001:db8:0:0::/64');
    expect(rateLimitSubject('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
  });

  it('treats IPv4-mapped IPv6 addresses as the IPv4 client they are', () => {
    expect(rateLimitSubject('::ffff:198.51.100.7')).toBe('198.51.100.7');
    expect(rateLimitSubject('::ffff:c633:6407')).toBe('198.51.100.7');
  });

  it('leaves anything unparseable untouched (it still gets its own bucket)', () => {
    expect(rateLimitSubject('unknown')).toBe('unknown');
    expect(rateLimitSubject('1:2:3')).toBe('1:2:3');
    expect(ipv6Prefix('2001:db8::1::2')).toBeNull();
    expect(ipv6Prefix('2001:db8:zzzz::1')).toBeNull();
  });
});

describe('MemoryCache', () => {
  it('expires entries and evicts the least recently used', () => {
    const cache = new MemoryCache<number>(2);
    cache.set('a', 1, 1000, 0);
    cache.set('b', 2, 1000, 0);
    expect(cache.get('a', 10)).toBe(1); // "a" is now the most recent
    cache.set('c', 3, 1000, 20);
    expect(cache.get('b', 30)).toBeUndefined();
    expect(cache.get('a', 30)).toBe(1);
    expect(cache.get('a', 2000)).toBeUndefined();
    expect(cache.size).toBe(1);
  });
});
