/**
 * Rate-limits a notice that may fire in bursts (e.g. "an unavailable video was skipped" when a whole playlist went
 * private): the first event is shown at once, the following ones within `gap` ms are counted and summed up in ONE
 * later notice when the gap is over. So at most one notice per `gap`, and nothing is silently lost.
 */
export interface BurstNoticeOptions {
  /** Minimum time between two notices (ms). */
  gap: number;
  /** Shows the notice; `count` = events it covers (1 for the first one, ≥ 1 for a summary). */
  show: (count: number, summary: boolean) => void;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => unknown;
}

export function createBurstNotice(opts: BurstNoticeOptions): () => void {
  const now = opts.now ?? Date.now;
  const schedule = opts.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  let lastShown = -Infinity;
  let pending = 0;
  let scheduled = false;

  const flush = () => {
    scheduled = false;
    if (!pending) return;
    const count = pending;
    pending = 0;
    lastShown = now();
    opts.show(count, true);
  };

  return () => {
    const t = now();
    if (!scheduled && t - lastShown >= opts.gap) {
      lastShown = t;
      opts.show(1, false);
      return;
    }
    pending++;
    if (!scheduled) {
      scheduled = true;
      schedule(flush, Math.max(0, lastShown + opts.gap - t));
    }
  };
}
