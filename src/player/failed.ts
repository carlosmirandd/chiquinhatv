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
  /** Incremented on every change, so callers can memoize. */
  version = 0;

  constructor(private now: () => number = Date.now) {
    const saved = storage.read<Record<string, number>>(KEY, {});
    const t = this.now();
    this.map = new Map(Object.entries(saved).filter(([, exp]) => exp > t));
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

  /** Snapshot used by the scheduler. */
  asSet(): ReadonlySet<string> {
    if (!this.cache) {
      const t = this.now();
      this.cache = new Set([...this.map].filter(([, exp]) => exp > t).map(([id]) => id));
    }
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
