/**
 * Videos that failed to play on this device. Embedding errors (removed, private, embed disabled) are
 * remembered for 7 days; transient errors only for the session. The scheduler skips them.
 */
import { storage } from '../state/store';

const KEY = 'chiquinhatv:failed:v1';
const WEEK = 7 * 86_400_000;
const SESSION = 30 * 60_000;

export class FailedVideos {
  private map: Map<string, number>;
  private cache: Set<string> | null = null;
  /** The snapshot is valid until the earliest expiry among its entries. */
  private cacheUntil = Infinity;
  /** Incremented on every change (including an entry expiring), so callers can memoize. */
  version = 0;

  constructor(private now: () => number = Date.now) {
    const saved = storage.read<Record<string, number>>(KEY, {});
    const t = this.now();
    // No entry is saved for longer than a week: a later expiry was written under a ?t= preview of a future date
    // (a day of slack for a device clock that is behind, before the shared clock corrects it).
    const latest = t + WEEK + 86_400_000;
    this.map = new Map(
      Object.entries(saved).filter(([, exp]) => typeof exp === 'number' && exp > t && exp <= latest),
    );
  }

  add(videoId: string, persistent: boolean): void {
    const exp = this.now() + (persistent ? WEEK : SESSION);
    this.map.set(videoId, exp);
    this.cache = null;
    this.version++;
    if (persistent) this.save();
  }

  has(videoId: string): boolean {
    const exp = this.map.get(videoId);
    return exp !== undefined && exp > this.now();
  }

  clear(): void {
    this.map.clear();
    this.cache = null;
    this.version++;
    this.save();
  }

  /** Snapshot used by the scheduler. Rebuilt when an entry expires, so a transient failure ends on time. */
  asSet(): ReadonlySet<string> {
    const t = this.now();
    if (this.cache && t < this.cacheUntil) return this.cache;
    const expiring = !!this.cache;
    const ids: string[] = [];
    let until = Infinity;
    for (const [id, exp] of this.map) {
      if (exp > t) {
        ids.push(id);
        until = Math.min(until, exp);
      } else {
        this.map.delete(id);
      }
    }
    this.cache = new Set(ids);
    this.cacheUntil = until;
    if (expiring) this.version++;
    return this.cache;
  }

  get size(): number {
    return this.asSet().size;
  }

  private save(): void {
    const t = this.now();
    const out: Record<string, number> = {};
    for (const [id, exp] of this.map) if (exp > t && exp - t > SESSION) out[id] = exp;
    storage.write(KEY, out);
  }
}
