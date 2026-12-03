/**
 * First-visit hint chip (hint.ts): the pure rules, tested in hintLogic.test.ts.
 *
 * The hint teaches the keyboard (↑ ↓, G, ?), so it only suits a device with a fine pointer (a computer, so most
 * likely a keyboard), never kids mode (calm, nothing extra for children) nor TV mode (remotes have their own help
 * sheet), and only after the first-run consent. It shows on the first visits until the viewer changes channel or
 * closes it; from then on it is never shown again. Its record lives in localStorage under HINT_KEY.
 */

export const HINT_KEY = 'chiquinhatv:hint:v1';
/** Visits (page loads) on which the hint may appear; after that it stops by itself. */
export const HINT_MAX_VISITS = 3;

export interface HintRecord {
  /** Visits on which the hint was actually shown. */
  visits: number;
  /** Closed, or made pointless by a channel change: never shown again. */
  done: boolean;
}

export interface HintEnv {
  /** matchMedia('(pointer: fine)'). */
  finePointer: boolean;
  kids: boolean;
  tvMode: boolean;
  /** The first-run consent was given (before it, #screen shows the consent card). */
  consented: boolean;
}

/** Whatever localStorage holds (missing, old, edited by hand) as a valid record. */
export function sanitizeHintRecord(raw: unknown): HintRecord {
  if (!raw || typeof raw !== 'object') return { visits: 0, done: false };
  const r = raw as Record<string, unknown>;
  const visits =
    typeof r.visits === 'number' && Number.isFinite(r.visits) ? Math.max(0, Math.floor(r.visits)) : 0;
  return { visits, done: r.done === true };
}

/** This visit may show the hint. Decided once per page load, before the visit is counted. */
export function hintAllowedThisVisit(record: HintRecord): boolean {
  return !record.done && record.visits < HINT_MAX_VISITS;
}

/** The device and the current mode suit the hint (re-checked whenever one of them changes). */
export function hintSuits(env: HintEnv): boolean {
  return env.finePointer && env.consented && !env.kids && !env.tvMode;
}

/** The hint was shown on one more visit. */
export function countVisit(record: HintRecord): HintRecord {
  return { ...record, visits: record.visits + 1 };
}

/** Closed or obsolete: never again. */
export function finishHint(record: HintRecord): HintRecord {
  return { ...record, done: true };
}
