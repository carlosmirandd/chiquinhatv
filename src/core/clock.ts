/**
 * Shared clock. "Everyone sees the same thing" only works if every device agrees on the time, and many
 * device clocks are off by seconds or minutes. We estimate the offset against a server clock with
 * Cristian's algorithm (sample the round trip, keep the sample with the lowest RTT) and use
 * `Date.now() + offset` everywhere.
 *
 * Sources, in order: the Worker's /time endpoint (ms precision), then the `Date` header of a HEAD
 * request to our own static host (1 s precision) when /time fails in any way (network error, HTTP error such as a
 * 429 from the rate limiter, unexpected body). If both fail the offset stays as it was (0 on a first visit).
 *
 * The offset is not measured once for good: the device clock itself can be stepped later (NTP fixing a TV box or a
 * kiosk without a battery-backed clock shortly after boot, the viewer setting the time). `check()`, called every
 * tick, compares how far the device clock moved with the monotonic clock (performance.now) and asks for a new
 * measurement when they disagree; main.ts also re-measures every 30 min and when the tab comes back.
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
/** Device and monotonic clocks may disagree by this much between two checks before it counts as a step (ms). */
const JUMP_TOLERANCE = 2000;
/** A device clock that keeps jumping is re-measured at most this often (monotonic ms). */
const JUMP_RESYNC_GAP = 60_000;
/** A new measurement replaces the current offset only when they differ by at least this much (ms). */
const MIN_CHANGE = 1000;

/** Throws on any failure (network, HTTP status, body), so the caller falls back to the Date header. */
async function sampleWorker(workerUrl: string): Promise<ClockSample> {
  const t0 = Date.now();
  const res = await fetch(`${workerUrl}/time`, { cache: 'no-store' });
  const t1 = Date.now();
  if (!res.ok) throw new Error(`/time: HTTP ${res.status}`);
  const body = (await res.json()) as { now?: unknown };
  if (typeof body.now !== 'number' || !Number.isFinite(body.now)) throw new Error('/time: no "now" in reply');
  return sampleOffset(t0, t1, body.now);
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
  private inflight: Promise<number> | null = null;
  /** performance.now() when the last measurement ended. */
  private lastSync = -Infinity;
  /** Device clock and monotonic clock at the last check(). */
  private lastWall = Date.now();
  private lastMono = performance.now();
  /** A step of the device clock was seen and not re-measured yet. */
  private jumpPending = false;
  private lastJumpSync = -Infinity;
  /** performance.now() when the last measurement that got an answer from a server started. */
  private lastMeasuredStart = -Infinity;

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

  /**
   * performance.now() when the last successful measurement (one that got a server answer) started, -Infinity before
   * the first one on this page. A measurement that started after a step of the device clock vouches for now() after
   * that step (the kids rules use it, see src/ui/kids/kidsClock.ts).
   */
  get measuredSince(): number {
    return this.lastMeasuredStart;
  }

  /**
   * Measure the offset (3 samples). Differences under 1 s are ignored: not worth a visible jump of the picture.
   * A measurement already running is shared; with `minGap` (ms) nothing is measured if the last one ended less than
   * that long ago. Resolves to the offset in force afterwards.
   */
  sync(opts: { minGap?: number } = {}): Promise<number> {
    if (this.inflight) return this.inflight;
    if (opts.minGap && performance.now() - this.lastSync < opts.minGap) return Promise.resolve(this.offset);
    this.inflight = this.measure().finally(() => {
      this.inflight = null;
      this.lastSync = performance.now();
    });
    return this.inflight;
  }

  /**
   * Called every tick (any interval works). Returns true when the device clock was stepped since the last call and
   * the caller should re-measure (sync) and re-tune. A step back is certain (the monotonic clock never runs ahead of
   * real time), so it is compensated at once and now() stays continuous. A step ahead is only measured: it can also
   * be a device that slept, during which the monotonic clock may stop. At most one request per minute even if the
   * device clock keeps jumping; a step seen meanwhile is reported when the minute is over.
   */
  check(): boolean {
    const wall = Date.now();
    const mono = performance.now();
    const jump = wall - this.lastWall - (mono - this.lastMono);
    this.lastWall = wall;
    this.lastMono = mono;
    if (Math.abs(jump) > JUMP_TOLERANCE) {
      if (jump < 0) {
        this.offset = Math.round(this.offset - jump);
        this.save();
      }
      this.jumpPending = true;
    }
    if (!this.jumpPending || this.inflight || mono - this.lastJumpSync < JUMP_RESYNC_GAP) return false;
    this.jumpPending = false;
    this.lastJumpSync = mono;
    return true;
  }

  private async measure(): Promise<number> {
    const started = performance.now();
    const samples: ClockSample[] = [];
    let useWorker = !!this.workerUrl;
    // A sample that straddles a step of the device clock has a negative round trip: worthless (and "lowest").
    const keep = (s: ClockSample | null) => {
      if (s && s.rtt >= 0) samples.push(s);
    };
    for (let i = 0; i < 3; i++) {
      try {
        keep(useWorker ? await sampleWorker(this.workerUrl) : await sampleHead(location.href));
      } catch {
        if (!useWorker) continue;
        // /time failed (down, rate limited, broken): the static host's Date header for the rest of this measurement.
        useWorker = false;
        try {
          keep(await sampleHead(location.href));
        } catch {}
      }
    }
    if (!samples.length) return this.offset;
    const measured = bestOffset(samples);
    const next = Math.abs(measured) < MIN_CHANGE ? 0 : Math.round(measured);
    if (!this.synced || Math.abs(next - this.offset) >= MIN_CHANGE) this.offset = next;
    this.synced = true;
    this.lastMeasuredStart = Math.max(this.lastMeasuredStart, started);
    this.save();
    return this.offset;
  }

  private save(): void {
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ offset: this.offset }));
    } catch {}
  }
}
