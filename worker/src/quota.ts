/**
 * Daily budget of YouTube Data API quota units for the interactive routes (`/resolve`, `/videos`).
 *
 * The Data API quota (10,000 units a day by default) resets at midnight Pacific time and is shared by everything that
 * uses the key: these routes, the weekly cron and, when the owner reuses the key, the CI `grade:sync`. Per-IP rate
 * limits alone cannot protect it (one client can still spend 9 units per request, and many IPs add up), so every
 * cache miss first RESERVES its worst-case cost here, and the unused part is given back (SETTLE) after the call:
 *
 * - a daily budget for everyone (default 8,000 units) keeps at least a fifth of the quota for the cron and the
 *   deploy, so they keep working even when the interactive routes are flooded;
 * - a daily budget per client (default 1,000 units per IPv4 address or IPv6 /64) keeps one client from taking it all.
 *
 * The cron does not go through this budget. The counter lives in one Durable Object (`QUOTA` binding, class
 * `QuotaCounter`): exact and shared by every Cloudflare location. Without the binding (or while it fails) each isolate
 * counts in memory: best effort, like the in-memory rate limits. Clients are the salted hashes of rateLimit.ts, never
 * IPs, and everything is deleted when the Pacific day changes.
 */

export const DEFAULT_DAILY_UNITS = 8000;
export const DEFAULT_CLIENT_DAILY_UNITS = 1000;

export interface QuotaLimits {
  /** Units per Pacific day for every interactive call together. */
  daily: number;
  /** Units per Pacific day for one client. */
  perClient: number;
}

export interface QuotaEnv {
  /** Optional var: daily units for /resolve + /videos (default 8000). */
  YOUTUBE_DAILY_BUDGET?: string;
  /** Optional var: daily units for one IP or IPv6 /64 (default 1000). */
  YOUTUBE_DAILY_BUDGET_PER_IP?: string;
}

const positiveInt = (raw: string | undefined, fallback: number): number => {
  const value = Number((raw ?? '').trim());
  return raw && Number.isSafeInteger(value) && value > 0 ? value : fallback;
};

export function quotaLimits(env: QuotaEnv): QuotaLimits {
  return {
    daily: positiveInt(env.YOUTUBE_DAILY_BUDGET, DEFAULT_DAILY_UNITS),
    perClient: positiveInt(env.YOUTUBE_DAILY_BUDGET_PER_IP, DEFAULT_CLIENT_DAILY_UNITS),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The quota day (America/Los_Angeles)
// ---------------------------------------------------------------------------------------------------------------

export interface QuotaDay {
  /** `YYYY-MM-DD` in Pacific time. */
  day: string;
  /** Seconds until the quota resets (approximate on the two daylight-saving days). */
  secondsLeft: number;
}

let pacific: Intl.DateTimeFormat | null | undefined;

function pacificParts(now: number): Record<string, string> | null {
  if (pacific === undefined) {
    try {
      pacific = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles',
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      pacific = null;
    }
  }
  if (!pacific) return null;
  return Object.fromEntries(pacific.formatToParts(now).map((p) => [p.type, p.value]));
}

/** Pacific standard time (UTC-8): the fallback when the runtime has no time zone data (at most one hour off). */
function pstParts(now: number): Record<string, string> {
  const d = new Date(now - 8 * 3_600_000);
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    year: String(d.getUTCFullYear()),
    month: two(d.getUTCMonth() + 1),
    day: two(d.getUTCDate()),
    hour: two(d.getUTCHours()),
    minute: two(d.getUTCMinutes()),
    second: two(d.getUTCSeconds()),
  };
}

export function quotaDay(now: number): QuotaDay {
  const parts = pacificParts(now) ?? pstParts(now);
  const elapsed = Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second);
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    secondsLeft: Math.max(1, 86_400 - (Number.isFinite(elapsed) ? elapsed : 0)),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The ledger (shared by the Durable Object and the in-memory fallback)
// ---------------------------------------------------------------------------------------------------------------

export type QuotaOp =
  | { op: 'reserve'; day: string; client: string; units: number; limits: QuotaLimits }
  /** `units` = spent − reserved (negative gives units back). */
  | { op: 'settle'; day: string; client: string; units: number };

export type QuotaDecision =
  /** `remaining`: units left for everyone today. */
  | { ok: true; remaining: number }
  /** `remaining`: units left in the scope that refused. */
  | { ok: false; scope: 'daily' | 'client'; remaining: number };

/** The slice of `DurableObjectStorage` the ledger uses. */
export interface LedgerStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T>(entries: Record<string, T>): Promise<void>;
  deleteAll(): Promise<void>;
}

/** `LedgerStorage` in a Map (the in-memory fallback, and tests). */
export class MapStorage implements LedgerStorage {
  private readonly map = new Map<string, unknown>();

  get size(): number {
    return this.map.size;
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined;
  }

  async put<T>(entries: Record<string, T>): Promise<void> {
    for (const [key, value] of Object.entries(entries)) this.map.set(key, value);
  }

  async deleteAll(): Promise<void> {
    this.map.clear();
  }
}

const count = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0);

/**
 * Applies one operation. Storage keys: `day`, `total` and `c:<client>`; a new day wipes the previous one. Callers
 * must not interleave operations on the same storage (a Durable Object processes one at a time; the memory store
 * queues them).
 */
export async function applyQuotaOp(storage: LedgerStorage, op: QuotaOp): Promise<QuotaDecision> {
  const clientKey = `c:${op.client}`;
  const sameDay = (await storage.get<string>('day')) === op.day;
  if (op.op === 'settle') {
    // A settle that arrives after midnight belongs to a day that is gone.
    if (!sameDay) return { ok: true, remaining: 0 };
    const total = Math.max(0, count(await storage.get('total')) + op.units);
    const client = Math.max(0, count(await storage.get(clientKey)) + op.units);
    await storage.put({ total, [clientKey]: client });
    return { ok: true, remaining: 0 };
  }

  if (!sameDay) {
    await storage.deleteAll();
    await storage.put({ day: op.day });
  }
  const total = sameDay ? count(await storage.get('total')) : 0;
  const client = sameDay ? count(await storage.get(clientKey)) : 0;
  const { daily, perClient } = op.limits;
  if (client + op.units > perClient)
    return { ok: false, scope: 'client', remaining: Math.max(0, perClient - client) };
  if (total + op.units > daily) return { ok: false, scope: 'daily', remaining: Math.max(0, daily - total) };
  await storage.put({ total: total + op.units, [clientKey]: client + op.units });
  return { ok: true, remaining: daily - total - op.units };
}

export interface QuotaStore {
  apply(op: QuotaOp): Promise<QuotaDecision>;
}

/** Per-isolate fallback: operations run one after the other, like in a Durable Object. */
export class MemoryQuotaStore implements QuotaStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: LedgerStorage = new MapStorage()) {}

  apply(op: QuotaOp): Promise<QuotaDecision> {
    const result = this.queue.then(() => applyQuotaOp(this.storage, op));
    this.queue = result.catch(() => {});
    return result;
  }
}

/** The global counter, through the `QUOTA` Durable Object binding (one object for the whole Worker). */
export class DurableQuotaStore implements QuotaStore {
  constructor(private readonly namespace: DurableObjectNamespace) {}

  async apply(op: QuotaOp): Promise<QuotaDecision> {
    const stub = this.namespace.get(this.namespace.idFromName('youtube-quota'));
    const res = await stub.fetch('https://quota.internal/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(op),
    });
    if (!res.ok) throw new Error(`quota counter: HTTP ${res.status}`);
    return (await res.json()) as QuotaDecision;
  }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Clients are salted hashes (hex) in practice; any short token is accepted. */
const CLIENT_RE = /^[\w-]{1,64}$/;
const MAX_OP_UNITS = 10_000;

const isUnits = (v: unknown, min: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= MAX_OP_UNITS;
const isLimit = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

function parseOp(raw: unknown): QuotaOp | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.day !== 'string' || !DAY_RE.test(r.day)) return null;
  if (typeof r.client !== 'string' || !CLIENT_RE.test(r.client)) return null;
  if (r.op === 'settle' && isUnits(r.units, -MAX_OP_UNITS))
    return { op: 'settle', day: r.day, client: r.client, units: r.units };
  if (r.op !== 'reserve' || !isUnits(r.units, 1)) return null;
  const limits = r.limits as Record<string, unknown> | null | undefined;
  if (typeof limits !== 'object' || limits === null || !isLimit(limits.daily) || !isLimit(limits.perClient))
    return null;
  return {
    op: 'reserve',
    day: r.day,
    client: r.client,
    units: r.units,
    limits: { daily: limits.daily, perClient: limits.perClient },
  };
}

/**
 * The Durable Object behind the `QUOTA` binding (exported by index.ts; declared in wrangler.toml with a
 * `new_sqlite_classes` migration, which the Workers free plan supports). It is only reachable through the binding,
 * never from the internet. A Durable Object handles one request at a time while its storage calls run, so the
 * read-check-write in `applyQuotaOp` is atomic.
 */
export class QuotaCounter implements DurableObject {
  constructor(
    private readonly state: { storage: LedgerStorage },
    _env?: unknown,
  ) {}

  async fetch(request: Request): Promise<Response> {
    let op: QuotaOp | null;
    try {
      op = parseOp(await request.json());
    } catch {
      op = null;
    }
    if (!op) return Response.json({ error: 'invalid-op' }, { status: 400 });
    return Response.json(await applyQuotaOp(this.state.storage, op));
  }
}
