/**
 * Sound unlock. Browsers let a page play sound only after the viewer interacted with it (user activation), and only
 * some input events give that activation (HTML "activation-triggering input events"): a key press other than
 * Escape, a mouse button going down, a touch or pen being lifted (a swipe never), a click. A touch `pointerdown` is
 * not one of them: unmuting there runs before the activation exists (or without one, when the touch becomes a
 * scroll), and Chrome then pauses the unmuted video instead of playing it.
 */

/** Event types listened to (capture phase, on the window). */
export const ACTIVATION_EVENTS = [
  'keydown',
  'mousedown',
  'pointerdown',
  'pointerup',
  'touchend',
  'click',
] as const;

interface InputLike {
  type: string;
  key?: string;
  pointerType?: string;
  isTrusted?: boolean;
}

/** True when this input event gives the page user activation (fallback for browsers without navigator.userActivation). */
export function isActivationEvent(e: InputLike): boolean {
  if (e.isTrusted === false) return false;
  switch (e.type) {
    case 'keydown':
      return e.key !== 'Escape';
    case 'mousedown':
    case 'touchend':
    case 'click':
      return true;
    case 'pointerdown':
      return e.pointerType === 'mouse';
    case 'pointerup':
      return e.pointerType !== 'mouse';
    default:
      return false;
  }
}

interface UserActivationNavigator {
  userActivation?: { hasBeenActive: boolean };
}

/**
 * Calls `run` once, at the first input event after which the page has user activation. Where the browser reports
 * it (navigator.userActivation, set before the event is dispatched) that report decides; elsewhere the event type
 * does. Returns a function that stops listening.
 */
export function onFirstActivation(
  target: {
    addEventListener: EventTarget['addEventListener'];
    removeEventListener: EventTarget['removeEventListener'];
  },
  run: () => void,
  nav: UserActivationNavigator | undefined = typeof navigator === 'undefined'
    ? undefined
    : (navigator as UserActivationNavigator),
): () => void {
  const listener = (e: Event) => {
    const reported = nav?.userActivation;
    if (!(reported ? reported.hasBeenActive : isActivationEvent(e as unknown as InputLike))) return;
    stop();
    run();
  };
  const stop = () => {
    for (const type of ACTIVATION_EVENTS) target.removeEventListener(type, listener, true);
  };
  for (const type of ACTIVATION_EVENTS) target.addEventListener(type, listener, true);
  return stop;
}
