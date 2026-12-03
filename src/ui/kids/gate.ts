/**
 * Parental gate sheet: "Para adultos — Quanto é 7 × 8 + 3?" answered on a big number pad.
 *
 * Works with touch, mouse, keyboard (digits, Backspace, Enter) and TV remotes (arrows + Enter on the pad, number
 * keys when the remote has them). Three wrong answers lock it for 30 s, and every further lockout doubles the wait
 * (up to 15 min) until somebody answers right (gateLogic.ts). The lock survives closing the sheet or the app, is
 * shared by every window of the app, and runs on the kids clock (kidsClock.ts), so moving the device clock does not
 * end it. The lockout is announced once to screen readers; the per-second countdown is visual only.
 *
 * After success the same sheet is reused for what comes next (parent menu, kids settings) through a GateFlow, so the
 * player is not re-tuned between two sheets (opening a sheet puts the engine in standby).
 */
import type { AppContext } from '../../app/context';
import { t } from '../../i18n';
import { storage } from '../../state/store';
import { h, replace, setText } from '../dom';
import { icon } from '../icons';
import { openSheet, type SheetHandle } from '../overlay';
import {
  attemptsLeft,
  cooldownSeconds,
  createProblem,
  sanitizeLock,
  settleLock,
  strictestLock,
  submitAnswer,
  typeDigit,
  type GateLock,
  type GateProblem,
} from './gateLogic';
import { kidsNow } from './kidsClock';

const LOCK_KEY = 'chiquinhatv:kids:gate';
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/** The sheet after the gate was passed: swap its content or close it. */
export interface GateFlow {
  /** Replace the title and the body of the sheet and move focus into the new content. */
  show(title: string, body: Node, focus?: HTMLElement | null): void;
  close(): void;
  readonly sheet: SheetHandle;
}

/** Only one gate at a time (a second request while one is open is ignored). */
let openGateSheet: SheetHandle | null = null;

/**
 * Open the gate. `onPass` receives the still-open sheet; `onCancel` runs if it is closed without passing.
 * Returns false when a gate was already open (nothing happens then).
 */
export function openGate(ctx: AppContext, onPass: (flow: GateFlow) => void, onCancel?: () => void): boolean {
  if (openGateSheet) return false;

  // The lockout is saved for later: the real time, which the device's clock settings cannot move (kidsClock.ts).
  const now = () => kidsNow(ctx);
  const storedLock = () => sanitizeLock(storage.read<unknown>(LOCK_KEY, null));
  let problem: GateProblem = createProblem();
  let input = '';
  let lock: GateLock = settleLock(storedLock(), now());
  let passed = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const saveLock = () => storage.write(LOCK_KEY, lock);

  // ---- DOM ----
  const questionVisual = h('span', { attrs: { 'aria-hidden': 'true' } });
  const questionSpoken = h('span', { class: 'visually-hidden' });
  const question = h('p', { class: 'kids-gate__question', attrs: { tabindex: '-1', 'aria-live': 'polite' } }, questionVisual, questionSpoken);
  const displayValue = h('span', { class: 'kids-gate__value' });
  const display = h(
    'p',
    { class: 'kids-gate__display' },
    h('span', { class: 'visually-hidden', text: `${t('kids.gate.answer')}: ` }),
    displayValue,
  );
  const status = h('p', { class: 'kids-gate__status', attrs: { role: 'status' } });
  // The lockout countdown, for the eyes only: `status` announces the lockout once, not once per second.
  const countdown = h('p', { class: 'kids-gate__status', attrs: { 'aria-hidden': 'true' }, hidden: true });

  const keys: HTMLButtonElement[] = [];
  const key = (content: string | SVGElement, onClick: () => void, cls = '', label?: string) => {
    const b = h(
      'button',
      { class: ['kids-gate__key', cls], type: 'button', attrs: { 'aria-label': label ?? null }, on: { click: onClick } },
      content,
    );
    keys.push(b);
    return b;
  };
  for (const d of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) key(d, () => press(d));
  const del = key(icon('backspace'), () => erase(), 'kids-gate__key--muted', t('kids.gate.delete'));
  key('0', () => press('0'));
  const ok = key(t('kids.gate.ok'), () => submit(), 'kids-gate__key--ok', t('kids.gate.okAria'));
  // Visual order: 1-9, then ⌫ 0 OK.
  const keypad = h('div', { class: 'kids-gate__keypad', attrs: { role: 'group', 'aria-label': t('kids.gate.keypad') } }, keys);

  const body = h(
    'div',
    { class: 'kids-gate' },
    h('div', { class: 'kids-gate__badge', attrs: { 'aria-hidden': 'true' } }, icon('lock')),
    h('p', { class: 'kids-gate__hint', text: t('kids.gate.hint') }),
    question,
    display,
    keypad,
    status,
    countdown,
  );

  // ---- rendering ----
  const renderQuestion = () => {
    setText(questionVisual, t('kids.gate.question', problem.a, problem.b, problem.c));
    setText(questionSpoken, t('kids.gate.questionAria', problem.a, problem.b, problem.c));
  };
  const renderInput = () => {
    setText(displayValue, input || '?');
    display.classList.toggle('is-empty', !input);
    const locked = cooldownSeconds(lock, now()) > 0;
    ok.disabled = locked || !input;
    del.disabled = locked || !input;
    // A key that just became disabled loses focus: keep it on the pad (TV remotes have no pointer).
    const active = document.activeElement;
    if (active instanceof HTMLButtonElement && active.disabled && keys.includes(active)) keys.find((k) => !k.disabled)?.focus();
  };
  const setLocked = (locked: boolean) => {
    for (const k of keys) if (k !== ok && k !== del) k.disabled = locked;
    keypad.classList.toggle('is-locked', locked);
    renderInput();
  };

  // ---- actions ----
  const press = (digit: string) => {
    if (passed || cooldownSeconds(lock, now()) > 0) return;
    input = typeDigit(input, digit);
    renderInput();
  };
  const erase = () => {
    if (passed) return;
    input = input.slice(0, -1);
    renderInput();
  };
  const submit = () => {
    if (passed || !input) return;
    // Another window of the app may have used attempts or locked the gate meanwhile.
    lock = strictestLock(lock, storedLock());
    const result = submitAnswer(lock, problem, input, now());
    lock = result.lock;
    saveLock();
    if (result.outcome === 'correct') {
      pass();
      return;
    }
    // Every attempt gets a new problem, so guessing does not converge.
    input = '';
    problem = createProblem(Math.random, problem);
    renderQuestion();
    if (result.outcome === 'locked') startCooldown();
    else {
      setText(status, t('kids.gate.wrong', attemptsLeft(lock)));
      renderInput();
      keys[0]?.focus();
    }
  };

  /** Show the visual countdown (seconds left) or hide it (null); the status line stays for screen readers. */
  const showCountdown = (seconds: number | null) => {
    countdown.hidden = seconds === null;
    status.classList.toggle('visually-hidden', seconds !== null);
    if (seconds !== null) setText(countdown, t('kids.gate.locked', seconds));
  };
  const tickCooldown = () => {
    const s = cooldownSeconds(lock, now());
    if (s > 0) {
      setText(countdown, t('kids.gate.locked', s));
      return;
    }
    clearInterval(timer);
    timer = undefined;
    lock = settleLock(lock, now());
    saveLock();
    showCountdown(null);
    setLocked(false);
    setText(status, t('kids.gate.unlocked'));
    keys[0]?.focus();
  };
  const startCooldown = () => {
    const s = cooldownSeconds(lock, now());
    setLocked(true);
    // One announcement for the whole lockout.
    setText(status, t('kids.gate.locked', s));
    showCountdown(s);
    question.focus();
    clearInterval(timer);
    timer = setInterval(tickCooldown, 1000);
  };

  // Physical keyboard and remote: digits, Backspace, Enter; arrows move inside the pad.
  const onKey = (e: KeyboardEvent) => {
    if (passed || e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement | null;
    if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      press(e.key);
      // Typed on a keyboard or a remote's number keys: Enter should now confirm, so focus OK.
      if (!ok.disabled) ok.focus();
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      erase();
    } else if (e.key === 'Enter' && !(target instanceof HTMLButtonElement)) {
      e.preventDefault();
      submit();
    } else if (target instanceof HTMLButtonElement && keys.includes(target)) {
      const i = keys.indexOf(target);
      const col = i % 3;
      const moves: Record<string, number> = { ArrowLeft: col > 0 ? i - 1 : -1, ArrowRight: col < 2 ? i + 1 : -1, ArrowUp: i - 3, ArrowDown: i + 3 };
      const next = moves[e.key];
      if (next === undefined) return;
      const candidate = keys[next];
      if (candidate && !candidate.disabled) {
        e.preventDefault();
        e.stopPropagation();
        candidate.focus();
      }
    }
  };

  renderQuestion();
  renderInput();
  const startsLocked = cooldownSeconds(lock, now()) > 0;

  const sheet = openSheet({
    title: t('kids.gate.title'),
    body,
    className: 'kids-sheet',
    initialFocus: startsLocked ? question : keys[0],
    onClose: () => {
      clearInterval(timer);
      sheet.root.removeEventListener('keydown', onKey);
      openGateSheet = null;
      if (!passed) onCancel?.();
    },
  });
  openGateSheet = sheet;
  sheet.root.addEventListener('keydown', onKey);
  if (startsLocked) startCooldown();

  const titleEl = sheet.root.querySelector('.sheet__title');
  const flow: GateFlow = {
    sheet,
    show(title, content, focus) {
      if (titleEl) setText(titleEl, title);
      replace(sheet.body, content);
      sheet.body.scrollTop = 0;
      sheet.root.scrollTop = 0;
      requestAnimationFrame(() => {
        const target = focus ?? sheet.body.querySelector<HTMLElement>(FOCUSABLE);
        target?.focus({ preventScroll: true });
      });
    },
    close: () => sheet.close(),
  };

  function pass(): void {
    passed = true;
    clearInterval(timer);
    sheet.root.removeEventListener('keydown', onKey);
    onPass(flow);
  }

  return true;
}

/**
 * Ask for a grown-up. Resolves true when the problem was solved (the sheet is closed by then), false when the
 * sheet was dismissed or another gate is already open.
 */
export async function parentalGate(ctx: AppContext): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const opened = openGate(
      ctx,
      (flow) => {
        flow.close();
        resolve(true);
      },
      () => resolve(false),
    );
    if (!opened) resolve(false);
  });
}
