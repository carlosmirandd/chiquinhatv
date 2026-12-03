/**
 * Parental gate logic (DOM-free, unit tested).
 *
 * The gate asks a grown-up question that a 2–8-year-old is very unlikely to answer ("Quanto é 7 × 8 + 3?"),
 * typed on a number pad, and every attempt gets a fresh problem. Three wrong answers lock it; each new lockout
 * doubles the wait (30 s, 1 min, 2 min… up to 15 min) until somebody answers right, so a child repeating one
 * likely guess gets a couple of dozen tries an hour instead of hundreds. It is a speed bump for small hands (the usual
 * parental-gate pattern for child-directed apps), not a security boundary against adults: a grown-up who answers
 * right is never slowed down by the earlier lockouts.
 */

/** Source of randomness in [0, 1). Injected so tests are deterministic. */
export type Rng = () => number;

export interface GateProblem {
  a: number;
  b: number;
  c: number;
  /** a × b + c */
  answer: number;
}

/** Wrong answers allowed before the cooldown. */
export const MAX_ATTEMPTS = 3;
/** Cooldown after the first MAX_ATTEMPTS wrong answers; it doubles with every further lockout. */
export const COOLDOWN_MS = 30_000;
/** Longest cooldown. */
export const MAX_COOLDOWN_MS = 15 * 60_000;
/** Strikes kept at most (the cooldown stopped growing long before). */
const MAX_STRIKES = 20;
/** Answers are at most 9 × 9 + 9 = 90, so three digits are plenty (and stop endless typing). */
export const MAX_DIGITS = 3;

function randInt(rng: Rng, min: number, max: number): number {
  const n = min + Math.floor(rng() * (max - min + 1));
  return Math.min(max, Math.max(min, n));
}

/**
 * A new "a × b + c" problem. Factors are 3…9 (no trivial ×1/×2/×10) and the sum term 2…9, so answers land in
 * 11…90. Never repeats the previous answer, so a retry is a genuinely new question.
 */
export function createProblem(rng: Rng = Math.random, previous?: GateProblem): GateProblem {
  let problem: GateProblem | null = null;
  for (let i = 0; i < 12; i++) {
    const a = randInt(rng, 3, 9);
    const b = randInt(rng, 3, 9);
    const c = randInt(rng, 2, 9);
    problem = { a, b, c, answer: a * b + c };
    if (!previous || problem.answer !== previous.answer) return problem;
  }
  // A broken RNG keeps returning the same numbers: nudge the sum term so the answer still changes.
  const p = problem ?? { a: 7, b: 8, c: 3, answer: 59 };
  const c = p.c === 9 ? 2 : p.c + 1;
  return { a: p.a, b: p.b, c, answer: p.a * p.b + c };
}

/** Keep only digits, at most MAX_DIGITS. */
export function cleanInput(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, MAX_DIGITS);
}

/** Append one typed digit (ignored when full or not a digit). */
export function typeDigit(current: string, digit: string): string {
  return cleanInput(current + digit);
}

export function isCorrect(problem: GateProblem, input: string): boolean {
  const digits = cleanInput(input);
  return digits.length > 0 && Number(digits) === problem.answer;
}

/** Attempts and cooldown, persisted so closing and reopening the sheet (or the app) does not reset them. */
export interface GateLock {
  attempts: number;
  /** Epoch ms; 0 = not locked. */
  lockedUntil: number;
  /** Lockouts since the last right answer: each one doubles the next cooldown. */
  strikes: number;
}

export const UNLOCKED: GateLock = { attempts: 0, lockedUntil: 0, strikes: 0 };

/** Cooldown of the n-th lockout since the last right answer (n ≥ 1): 30 s, 1 min, 2 min… at most 15 min. */
export function cooldownFor(strikes: number): number {
  const n = Math.min(Math.max(1, Math.floor(strikes) || 1), MAX_STRIKES);
  return Math.min(COOLDOWN_MS * 2 ** (n - 1), MAX_COOLDOWN_MS);
}

/**
 * Normalize a lock against the clock: an expired cooldown gives fresh attempts (the strikes stay until a right
 * answer), and a cooldown that ends implausibly far in the future (the device clock moved backwards) is capped to
 * that lockout's cooldown from now.
 */
export function settleLock(lock: GateLock, now: number): GateLock {
  const strikes = lock.strikes;
  if (lock.lockedUntil <= 0) return lock.attempts >= MAX_ATTEMPTS ? { attempts: 0, lockedUntil: 0, strikes } : lock;
  if (now >= lock.lockedUntil) return { attempts: 0, lockedUntil: 0, strikes };
  const max = cooldownFor(strikes);
  if (lock.lockedUntil - now > max) return { attempts: MAX_ATTEMPTS, lockedUntil: now + max, strikes };
  return lock;
}

export function isLocked(lock: GateLock, now: number): boolean {
  const s = settleLock(lock, now);
  return s.lockedUntil > now;
}

/** Whole seconds left in the cooldown (0 when unlocked), rounded up so the countdown never shows 0 while locked. */
export function cooldownSeconds(lock: GateLock, now: number): number {
  const s = settleLock(lock, now);
  return s.lockedUntil > now ? Math.ceil((s.lockedUntil - now) / 1000) : 0;
}

export function attemptsLeft(lock: GateLock): number {
  return Math.max(0, MAX_ATTEMPTS - lock.attempts);
}

export type GateOutcome = 'correct' | 'wrong' | 'locked';

export interface GateResult {
  outcome: GateOutcome;
  lock: GateLock;
}

/**
 * Check an answer. 'locked' means either the gate was already cooling down (the answer is not even looked at) or
 * this wrong answer used the last attempt.
 */
export function submitAnswer(lock: GateLock, problem: GateProblem, input: string, now: number): GateResult {
  const current = settleLock(lock, now);
  if (current.lockedUntil > now) return { outcome: 'locked', lock: current };
  if (isCorrect(problem, input)) return { outcome: 'correct', lock: { ...UNLOCKED } };
  const attempts = current.attempts + 1;
  if (attempts >= MAX_ATTEMPTS) {
    const strikes = Math.min(current.strikes + 1, MAX_STRIKES);
    return { outcome: 'locked', lock: { attempts, lockedUntil: now + cooldownFor(strikes), strikes } };
  }
  return { outcome: 'wrong', lock: { attempts, lockedUntil: 0, strikes: current.strikes } };
}

/**
 * The stricter of two locks (this window's and the stored one, which another window of the app may have changed):
 * gates open in two windows share their attempts and lockouts.
 */
export function strictestLock(a: GateLock, b: GateLock): GateLock {
  return {
    attempts: Math.max(a.attempts, b.attempts),
    lockedUntil: Math.max(a.lockedUntil, b.lockedUntil),
    strikes: Math.max(a.strikes, b.strikes),
  };
}

/** Validate data read back from localStorage. */
export function sanitizeLock(raw: unknown): GateLock {
  if (!raw || typeof raw !== 'object') return { ...UNLOCKED };
  const r = raw as Partial<Record<keyof GateLock, unknown>>;
  const attempts = typeof r.attempts === 'number' && Number.isFinite(r.attempts) ? Math.max(0, Math.floor(r.attempts)) : 0;
  const lockedUntil = typeof r.lockedUntil === 'number' && Number.isFinite(r.lockedUntil) ? Math.max(0, r.lockedUntil) : 0;
  const strikes = typeof r.strikes === 'number' && Number.isFinite(r.strikes) ? Math.max(0, Math.floor(r.strikes)) : 0;
  return { attempts: Math.min(attempts, MAX_ATTEMPTS), lockedUntil, strikes: Math.min(strikes, MAX_STRIKES) };
}
