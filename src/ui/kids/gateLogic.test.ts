import { describe, expect, it } from 'vitest';
import {
  COOLDOWN_MS,
  MAX_ATTEMPTS,
  MAX_COOLDOWN_MS,
  UNLOCKED,
  attemptsLeft,
  cooldownFor,
  cleanInput,
  cooldownSeconds,
  createProblem,
  isCorrect,
  isLocked,
  sanitizeLock,
  settleLock,
  strictestLock,
  submitAnswer,
  typeDigit,
  type GateLock,
  type GateProblem,
} from './gateLogic';

/** Small deterministic PRNG (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const P: GateProblem = { a: 7, b: 8, c: 3, answer: 59 };

describe('createProblem', () => {
  it('builds a × b + c with non-trivial factors', () => {
    const rng = seeded(42);
    for (let i = 0; i < 500; i++) {
      const p = createProblem(rng);
      expect(p.a).toBeGreaterThanOrEqual(3);
      expect(p.a).toBeLessThanOrEqual(9);
      expect(p.b).toBeGreaterThanOrEqual(3);
      expect(p.b).toBeLessThanOrEqual(9);
      expect(p.c).toBeGreaterThanOrEqual(2);
      expect(p.c).toBeLessThanOrEqual(9);
      expect(p.answer).toBe(p.a * p.b + p.c);
      expect(p.answer).toBeGreaterThanOrEqual(11);
      expect(p.answer).toBeLessThanOrEqual(90);
    }
  });

  it('is random each time', () => {
    const rng = seeded(7);
    const answers = new Set(Array.from({ length: 50 }, () => createProblem(rng).answer));
    expect(answers.size).toBeGreaterThan(15);
  });

  it('never repeats the previous answer, even with a stuck RNG', () => {
    const rng = seeded(3);
    let prev = createProblem(rng);
    for (let i = 0; i < 200; i++) {
      const next = createProblem(rng, prev);
      expect(next.answer).not.toBe(prev.answer);
      prev = next;
    }
    const stuck = () => 0.5;
    const first = createProblem(stuck);
    const second = createProblem(stuck, first);
    expect(second.answer).not.toBe(first.answer);
    expect(second.answer).toBe(second.a * second.b + second.c);
  });

  it('survives an RNG that returns 1', () => {
    const p = createProblem(() => 1);
    expect(p.a).toBe(9);
    expect(p.c).toBe(9);
  });
});

describe('input', () => {
  it('keeps digits only, three at most', () => {
    expect(cleanInput(' 5a9 ')).toBe('59');
    expect(cleanInput('12345')).toBe('123');
    expect(typeDigit('12', '3')).toBe('123');
    expect(typeDigit('123', '4')).toBe('123');
    expect(typeDigit('1', 'x')).toBe('1');
  });

  it('checks the answer', () => {
    expect(isCorrect(P, '59')).toBe(true);
    expect(isCorrect(P, '059')).toBe(true);
    expect(isCorrect(P, '58')).toBe(false);
    expect(isCorrect(P, '')).toBe(false);
  });
});

describe('attempts and cooldown', () => {
  const t0 = 1_000_000;

  it('accepts the right answer and resets the attempts', () => {
    const r = submitAnswer({ attempts: 2, lockedUntil: 0, strikes: 2 }, P, '59', t0);
    expect(r.outcome).toBe('correct');
    expect(r.lock).toEqual(UNLOCKED);
  });

  it(`locks for 30 s after ${MAX_ATTEMPTS} wrong answers`, () => {
    let lock = { ...UNLOCKED };
    let r = submitAnswer(lock, P, '1', t0);
    expect(r.outcome).toBe('wrong');
    expect(attemptsLeft(r.lock)).toBe(2);
    lock = r.lock;
    r = submitAnswer(lock, P, '2', t0 + 1000);
    expect(r.outcome).toBe('wrong');
    expect(attemptsLeft(r.lock)).toBe(1);
    lock = r.lock;
    r = submitAnswer(lock, P, '3', t0 + 2000);
    expect(r.outcome).toBe('locked');
    expect(r.lock.lockedUntil).toBe(t0 + 2000 + COOLDOWN_MS);
    lock = r.lock;

    // While locked even the right answer is refused.
    expect(isLocked(lock, t0 + 3000)).toBe(true);
    expect(cooldownSeconds(lock, t0 + 3000)).toBe(29);
    expect(submitAnswer(lock, P, '59', t0 + 3000).outcome).toBe('locked');

    // After the cooldown the gate opens again with fresh attempts (the lockout is remembered until a right answer).
    const later = t0 + 2000 + COOLDOWN_MS;
    expect(isLocked(lock, later)).toBe(false);
    expect(cooldownSeconds(lock, later)).toBe(0);
    expect(settleLock(lock, later)).toEqual({ ...UNLOCKED, strikes: 1 });
    expect(submitAnswer(lock, P, '59', later).outcome).toBe('correct');
  });

  it('rounds the countdown up so it never shows 0 while locked', () => {
    const lock = { attempts: MAX_ATTEMPTS, lockedUntil: t0 + 200, strikes: 1 };
    expect(cooldownSeconds(lock, t0)).toBe(1);
  });

  it('caps a cooldown pushed into the future by a clock change', () => {
    const lock = { attempts: MAX_ATTEMPTS, lockedUntil: t0 + 10 * 60_000, strikes: 1 };
    const s = settleLock(lock, t0);
    expect(s.lockedUntil).toBe(t0 + COOLDOWN_MS);
    // The cap follows the escalated cooldown of that lock.
    const third = { attempts: MAX_ATTEMPTS, lockedUntil: t0 + 60 * 60_000, strikes: 3 };
    expect(settleLock(third, t0).lockedUntil).toBe(t0 + cooldownFor(3));
  });

  it('sanitizes stored data', () => {
    expect(sanitizeLock(null)).toEqual(UNLOCKED);
    expect(sanitizeLock('x')).toEqual(UNLOCKED);
    expect(sanitizeLock({ attempts: 99, lockedUntil: 5 })).toEqual({ attempts: MAX_ATTEMPTS, lockedUntil: 5, strikes: 0 });
    expect(sanitizeLock({ attempts: -1, lockedUntil: Number.NaN })).toEqual(UNLOCKED);
    expect(sanitizeLock({ attempts: 1.7, lockedUntil: 0 })).toEqual({ attempts: 1, lockedUntil: 0, strikes: 0 });
    expect(sanitizeLock({ attempts: 0, lockedUntil: 0, strikes: 2.6 })).toEqual({ attempts: 0, lockedUntil: 0, strikes: 2 });
    expect(sanitizeLock({ attempts: 0, lockedUntil: 0, strikes: 1e9 }).strikes).toBeLessThanOrEqual(20);
    expect(sanitizeLock({ attempts: 0, lockedUntil: 0, strikes: -3 }).strikes).toBe(0);
  });
});

describe('escalating lockout (a constant guess must not get through in minutes)', () => {
  const t0 = 5_000_000;

  /** Three wrong answers from `lock` at `now`: the lock that results. */
  function lockOut(lock: GateLock, now: number): GateLock {
    let current = lock;
    for (let i = 0; i < MAX_ATTEMPTS; i++) current = submitAnswer(current, P, '1', now + i).lock;
    return current;
  }

  it('doubles the cooldown with every lockout, up to the maximum', () => {
    expect(cooldownFor(1)).toBe(COOLDOWN_MS);
    expect(cooldownFor(2)).toBe(2 * COOLDOWN_MS);
    expect(cooldownFor(3)).toBe(4 * COOLDOWN_MS);
    expect(cooldownFor(99)).toBe(MAX_COOLDOWN_MS);
    for (let s = 1; s < 30; s++) expect(cooldownFor(s + 1)).toBeGreaterThanOrEqual(cooldownFor(s));

    let lock: GateLock = { ...UNLOCKED };
    let now = t0;
    const waits: number[] = [];
    for (let round = 0; round < 8; round++) {
      lock = lockOut(lock, now);
      expect(lock.lockedUntil).toBeGreaterThan(now);
      waits.push(lock.lockedUntil - (now + MAX_ATTEMPTS - 1));
      now = lock.lockedUntil;
      // The cooldown ends: fresh attempts, but the strikes stay.
      lock = settleLock(lock, now);
      expect(lock.attempts).toBe(0);
      expect(lock.lockedUntil).toBe(0);
      expect(lock.strikes).toBe(round + 1);
    }
    expect(waits.slice(0, 4)).toEqual([COOLDOWN_MS, 2 * COOLDOWN_MS, 4 * COOLDOWN_MS, 8 * COOLDOWN_MS]);
    expect(Math.max(...waits)).toBe(MAX_COOLDOWN_MS);
  });

  it('keeps the guessing rate low: two dozen guesses in the first hour (it was over 300)', () => {
    let lock: GateLock = { ...UNLOCKED };
    let now = t0;
    let guesses = 0;
    while (now < t0 + 3_600_000) {
      const r = submitAnswer(lock, P, '1', now);
      expect(r.outcome).not.toBe('correct');
      guesses++;
      lock = r.lock;
      // Guess again one second later, or as soon as the lockout ends.
      now = Math.max(now + 1000, lock.lockedUntil);
      lock = settleLock(lock, now);
    }
    expect(guesses).toBeLessThanOrEqual(24);
  });

  it('only a right answer clears the strikes', () => {
    let lock = lockOut({ ...UNLOCKED }, t0);
    lock = settleLock(lock, lock.lockedUntil);
    lock = lockOut(lock, t0 + 10 * 60_000);
    expect(lock.strikes).toBe(2);
    const later = lock.lockedUntil;
    const r = submitAnswer(settleLock(lock, later), P, '59', later);
    expect(r.outcome).toBe('correct');
    expect(r.lock).toEqual(UNLOCKED);
    // A grown-up who answers right is never slowed down by the child's earlier lockouts.
    expect(lockOut(r.lock, later + 1000).lockedUntil - (later + 1000 + MAX_ATTEMPTS - 1)).toBe(COOLDOWN_MS);
  });
});

describe('two windows', () => {
  it('a gate open in another window cannot hand out fresh attempts or shorter lockouts', () => {
    const here = { attempts: 1, lockedUntil: 0, strikes: 0 };
    const there = { attempts: 2, lockedUntil: 9_000, strikes: 3 };
    expect(strictestLock(here, there)).toEqual({ attempts: 2, lockedUntil: 9_000, strikes: 3 });
    expect(strictestLock(there, here)).toEqual({ attempts: 2, lockedUntil: 9_000, strikes: 3 });
    // Storage unavailable (reads back nothing): what this window knows still holds.
    expect(strictestLock(there, sanitizeLock(null))).toEqual(there);
  });
});
