/**
 * Shared clock. "Everyone sees the same thing" only works if every device agrees on the time, and many
 * device clocks are off by seconds or minutes. We estimate the offset against a server clock with
 * Cristian's algorithm (sample the round trip, keep the sample with the lowest RTT) and use
 * `Date.now() + offset` everywhere.
 *
 * Sources, in order: the Worker's /time endpoint (ms precision), then the `Date` header of a HEAD
 * request to our own static host (1 s precision). If both fail the offset stays 0.
 */

export interface ClockSample {
  offset: number;
  rtt: number;
}

/** Pure: best estimate from samples (lowest round-trip time wins). */
export function bestOffset(samples: ClockSample[]): number {
  if (!samples.length) return 0;
  return [...samples].sort((a, b) => a.rtt - b.rtt)[0]!.offset;
}

/** Pure: offset from one exchange. `serverMs` is the server time, measured between t0 and t1 (local clock). */
export function sampleOffset(localBefore: number, localAfter: number, serverMs: number): ClockSample {
  const rtt = localAfter - localBefore;
  return { offset: serverMs + rtt / 2 - localAfter, rtt };
}

const SESSION_KEY = 'chiquinhatv:clock';

async function sampleWorker(workerUrl: string): Promise<ClockSample | null> {
  const t0 = Date.now();
  const res = await fetch(`${workerUrl}/time`, { cache: 'no-store' });
  const t1 = Date.now();
  if (!res.ok) return null;
  const body = (await res.json()) as { now?: number };
  return typeof body.now === 'number' ? sampleOffset(t0, t1, body.now) : null;
}

async function sampleHead(url: string): Promise<ClockSample | null> {
  const t0 = Date.now();
  const res = await fetch(url, { method: 'HEAD', cache: 'no-store' });
  const t1 = Date.now();
  const date = res.headers.get('date');
  if (!date) return null;
  const server = Date.parse(date);
  // The header has 1 s precision: add half a second to centre the estimate.
  return Number.isFinite(server) ? sampleOffset(t0, t1, server + 500) : null;
}

export class Clock {
  offset = 0;
  private synced = false;

  constructor(private readonly workerUrl: string) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null') as { offset: number } | null;
      if (saved && Number.isFinite(saved.offset)) {
        this.offset = saved.offset;
        this.synced = true;
      }
    } catch {}
  }

  now(): number {
    return Date.now() + this.offset;
  }

  get isSynced(): boolean {
    return this.synced;
  }

  /** Measure the offset (3 samples). Offsets under 1 s are ignored: not worth a visible jump. */
  async sync(): Promise<number> {
    const samples: ClockSample[] = [];
    for (let i = 0; i < 3; i++) {
      try {
        const s = this.workerUrl ? await sampleWorker(this.workerUrl) : await sampleHead(location.href);
        if (s) samples.push(s);
      } catch {
        if (this.workerUrl) {
          try {
            const s = await sampleHead(location.href);
            if (s) samples.push(s);
          } catch {}
        }
      }
    }
    if (!samples.length) return this.offset;
    const measured = bestOffset(samples);
    this.offset = Math.abs(measured) < 1000 ? 0 : Math.round(measured);
    this.synced = true;
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ offset: this.offset }));
    } catch {}
    return this.offset;
  }
}
