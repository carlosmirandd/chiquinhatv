/**
 * Remote-control and keyboard input, normalized into a small set of app actions.
 *
 * TV platforms report the same button in very different ways:
 * - Samsung Tizen uses proprietary keyCodes (Back 10009, CH+ 427, Info 457, red 403…) and `XF86…` key names;
 * - LG webOS uses its own codes (Back 461) and sends CH+/CH− as PageUp/PageDown (33/34);
 * - Android TV / Fire TV / Chromecast use the W3C `key` names (GoBack, BrowserBack, ChannelUp, MediaPlayPause…);
 * - old TV browsers leave `key` empty or "Unidentified" and only fill `keyCode`.
 * `normalizeKey()` folds all of them into one vocabulary, so the rest of the module never looks at raw codes.
 *
 * Single-character shortcuts (letters, digits, "?") can be turned off (WCAG 2.1.4, for speech-input users and stray
 * key presses): `setSingleCharacterShortcuts(false)`, driven by the `singleKeyShortcuts` preference. Arrows,
 * PageUp/PageDown, Enter, Escape, Backspace, media keys and the remote's own buttons keep working.
 *
 * Pure (no DOM access) — see keys.test.ts.
 */

export type Direction = 'up' | 'down' | 'left' | 'right';
export type ColorKey = 'red' | 'green' | 'yellow' | 'blue';

/** Actions without parameters. */
export type SimpleAction =
  | 'enter'
  /** Back / Escape / GoBack / BrowserBack: close → leave full screen → back to the TV. */
  | 'back'
  /** Keyboard Backspace: last channel, or erase the last typed digit. */
  | 'backspace'
  | 'previousChannel'
  | 'info'
  | 'guide'
  | 'mute'
  | 'captions'
  | 'fullscreen'
  | 'random'
  | 'help';

export type KeyAction =
  | { type: 'arrow'; dir: Direction }
  | { type: 'digit'; digit: number }
  /** `dedicated` = a real CH± (or next/previous track) key, as opposed to PageUp/PageDown. */
  | { type: 'channel'; delta: 1 | -1; dedicated: boolean }
  | { type: 'color'; color: ColorKey }
  /**
   * Play, Pause or Play/Pause. The viewer can always pause; Play goes back to live (the schedule is linear).
   * `only` is set by a key that does one thing (a Pause-only or Play-only button); without it the key toggles.
   */
  | { type: 'playPause'; only?: 'play' | 'pause' }
  | { type: SimpleAction };

/** The subset of KeyboardEvent we read (so tests can pass plain objects). */
export interface KeyLike {
  key?: string;
  code?: string;
  keyCode?: number;
  which?: number;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

const act = (type: SimpleAction): KeyAction => ({ type });
const arrow = (dir: Direction): KeyAction => ({ type: 'arrow', dir });
const channel = (delta: 1 | -1, dedicated: boolean): KeyAction => ({ type: 'channel', delta, dedicated });
const color = (c: ColorKey): KeyAction => ({ type: 'color', color: c });
const playPause = (only?: 'play' | 'pause'): KeyAction =>
  only ? { type: 'playPause', only } : { type: 'playPause' };

// ---------------------------------------------------------------------------------------------------------------
// Single-character shortcuts on/off (WCAG 2.1.4)

let singleCharacterKeys = true;

/** Turn the letter, digit and "?" shortcuts on or off for the whole app (the settings module keeps it in sync). */
export function setSingleCharacterShortcuts(on: boolean): void {
  singleCharacterKeys = on;
}

/** Whether letters, digits and "?" currently act as shortcuts. */
export function singleCharacterShortcuts(): boolean {
  return singleCharacterKeys;
}

/**
 * The effective switch for a set of preferences: the viewer's choice, except in TV mode, where remotes send their
 * number buttons as plain digits ("1", keyCode 49) that cannot be told apart from a keyboard's.
 */
export function singleCharacterShortcutsWanted(prefs: {
  singleKeyShortcuts: boolean;
  tvMode: boolean;
}): boolean {
  return prefs.singleKeyShortcuts || prefs.tvMode;
}

export interface NormalizeOptions {
  /** Letters, digits and "?" act as shortcuts. Default: the app-wide switch (`setSingleCharacterShortcuts`). */
  singleCharacter?: boolean;
}

/** W3C UI Events `key` values (Android TV, Fire TV, modern TV browsers, PC keyboards) and Tizen XF86 names. */
const KEY_NAMES: Record<string, KeyAction> = {
  ArrowUp: arrow('up'),
  ArrowDown: arrow('down'),
  ArrowLeft: arrow('left'),
  ArrowRight: arrow('right'),
  // Legacy names (old Edge/IE-based TV browsers).
  Up: arrow('up'),
  Down: arrow('down'),
  Left: arrow('left'),
  Right: arrow('right'),

  Enter: act('enter'),
  Accept: act('enter'),
  Select: act('enter'),

  Escape: act('back'),
  Esc: act('back'),
  GoBack: act('back'),
  BrowserBack: act('back'),
  Back: act('back'),
  XF86Back: act('back'),

  Backspace: act('backspace'),

  ChannelUp: channel(1, true),
  ChannelDown: channel(-1, true),
  XF86RaiseChannel: channel(1, true),
  XF86LowerChannel: channel(-1, true),
  MediaTrackNext: channel(1, true),
  MediaTrackPrevious: channel(-1, true),
  PageUp: channel(1, false),
  PageDown: channel(-1, false),

  MediaLast: act('previousChannel'),
  PreviousChannel: act('previousChannel'),
  XF86PreviousChannel: act('previousChannel'),

  Info: act('info'),
  XF86Info: act('info'),
  Guide: act('guide'),
  XF86ChannelGuide: act('guide'),

  ColorF0Red: color('red'),
  ColorF1Green: color('green'),
  ColorF2Yellow: color('yellow'),
  ColorF3Blue: color('blue'),
  XF86Red: color('red'),
  XF86Green: color('green'),
  XF86Yellow: color('yellow'),
  XF86Blue: color('blue'),

  MediaPlayPause: playPause(),
  MediaPlay: playPause('play'),
  MediaPause: playPause('pause'),
  Pause: playPause('pause'), // the PC keyboard's Pause/Break key
  XF86PlayBack: playPause(),
  XF86AudioPlay: playPause(), // a toggle on most keyboards
  XF86AudioPause: playPause('pause'),

  Subtitle: act('captions'),
  ClosedCaptionToggle: act('captions'),
};

/** Single-character shortcuts (case-insensitive). */
const LETTERS: Record<string, KeyAction> = {
  m: act('mute'),
  c: act('captions'),
  f: act('fullscreen'),
  i: act('info'),
  g: act('guide'),
  r: act('random'),
  '?': act('help'),
};

/** TV-specific keyCodes: Samsung Tizen, LG webOS, HbbTV, and Windows media keys. Checked before generic codes. */
export const REMOTE_KEY_CODES: Readonly<Record<number, KeyAction>> = {
  10009: act('back'), // Tizen Back
  461: act('back'), // webOS / HbbTV VK_BACK
  166: act('back'), // BrowserBack
  427: channel(1, true), // Tizen ChannelUp
  428: channel(-1, true), // Tizen ChannelDown
  457: act('info'), // Tizen / webOS Info
  458: act('guide'), // Tizen Guide
  403: color('red'), // ColorF0Red (Tizen, webOS, HbbTV)
  404: color('green'),
  405: color('yellow'),
  406: color('blue'),
  10190: act('previousChannel'), // Tizen PreviousChannel
  10252: playPause(), // Tizen MediaPlayPause
  415: playPause('play'), // MediaPlay (Tizen, webOS)
  19: playPause('pause'), // MediaPause (Tizen, webOS) / Pause key
  179: playPause(), // Windows VK_MEDIA_PLAY_PAUSE
  176: channel(1, true), // Windows VK_MEDIA_NEXT_TRACK
  177: channel(-1, true), // Windows VK_MEDIA_PREV_TRACK
  10221: act('captions'), // Tizen Caption
};

/** Plain keyCodes, used only when the browser does not give a meaningful `key` (old TV browsers). */
const GENERIC_KEY_CODES: Readonly<Record<number, KeyAction>> = {
  37: arrow('left'),
  38: arrow('up'),
  39: arrow('right'),
  40: arrow('down'),
  13: act('enter'),
  27: act('back'),
  8: act('backspace'),
  33: channel(1, false), // PageUp (also LG CH+)
  34: channel(-1, false), // PageDown (also LG CH−)
};

/** Letter keyCodes of the same old browsers: single-character shortcuts, so they follow the on/off switch. */
const GENERIC_LETTER_CODES: Readonly<Record<number, KeyAction>> = {
  77: act('mute'),
  67: act('captions'),
  70: act('fullscreen'),
  73: act('info'),
  71: act('guide'),
  82: act('random'),
};

function digitFromCode(code: string | undefined): number | null {
  const m = code ? /^(?:Digit|Numpad)(\d)$/.exec(code) : null;
  return m ? Number(m[1]) : null;
}

function digitFromKeyCode(keyCode: number): number | null {
  if (keyCode >= 48 && keyCode <= 57) return keyCode - 48;
  if (keyCode >= 96 && keyCode <= 105) return keyCode - 96; // numpad
  return null;
}

/**
 * Translate a keyboard/remote event into an app action, or null when the key means nothing to the app
 * (or is a browser/OS shortcut: Ctrl/Cmd/Alt combinations are never taken over).
 * With single-character shortcuts off, letters, digits and "?" mean nothing (they type, scroll… as usual).
 */
export function normalizeKey(e: KeyLike, opts: NormalizeOptions = {}): KeyAction | null {
  const single = opts.singleCharacter ?? singleCharacterKeys;
  if (e.metaKey) return null;
  // Ctrl or Alt alone = browser/OS shortcut. Ctrl+Alt together is AltGr on Windows: allowed for printable chars.
  const altGr = !!e.ctrlKey && !!e.altKey;
  if ((e.ctrlKey || e.altKey) && !altGr) return null;

  const key = e.key ?? '';
  const keyCode = e.keyCode || e.which || 0;

  // 1) Printable characters: digits and letter shortcuts. Anything else printable is ignored on purpose
  //    (it must not fall through to keyCode matching, which depends on the keyboard layout).
  if (key.length === 1) {
    if (!single) return null;
    if (key >= '0' && key <= '9') return { type: 'digit', digit: Number(key) };
    return LETTERS[key.toLowerCase()] ?? null;
  }
  if (altGr) return null;

  // 2) Named keys.
  const named = KEY_NAMES[key];
  if (named) return named;

  // 3) TV remote codes (Tizen/webOS report many buttons only through keyCode).
  const remote = REMOTE_KEY_CODES[keyCode];
  if (remote) return remote;

  // 4) Browsers that give no usable `key`: fall back to `code` and generic keyCodes.
  if (key === '' || key === 'Unidentified') {
    const generic = GENERIC_KEY_CODES[keyCode];
    if (generic) return generic;
    if (!single) return null;
    const fromCode = digitFromCode(e.code);
    if (fromCode !== null) return { type: 'digit', digit: fromCode };
    const fromKeyCode = digitFromKeyCode(keyCode);
    if (fromKeyCode !== null) return { type: 'digit', digit: fromKeyCode };
    if (keyCode === 191 && e.shiftKey) return act('help');
    return GENERIC_LETTER_CODES[keyCode] ?? null;
  }
  return null;
}

/** Short human-readable name of an action (used by the `?debug=keys` tester). */
export function describeAction(action: KeyAction | null): string {
  if (!action) return '—';
  switch (action.type) {
    case 'arrow':
      return `arrow:${action.dir}`;
    case 'digit':
      return `digit:${action.digit}`;
    case 'channel':
      return `channel:${action.delta > 0 ? '+1' : '-1'}${action.dedicated ? '' : ' (page)'}`;
    case 'color':
      return `color:${action.color}`;
    case 'playPause':
      return action.only ? `playPause:${action.only}` : 'playPause';
    default:
      return action.type;
  }
}

/**
 * Tizen key names registered with `tizen.tvinputdevice.registerKey()`: without registration the TV keeps
 * these buttons for itself and the page never sees them. Arrows, Enter and Back are always delivered.
 */
export const TIZEN_KEYS: readonly string[] = [
  'ChannelUp',
  'ChannelDown',
  'PreviousChannel',
  'Info',
  'Guide',
  'ColorF0Red',
  'ColorF1Green',
  'ColorF2Yellow',
  'ColorF3Blue',
  'MediaPlayPause',
  'MediaPlay',
  'MediaPause',
  'MediaTrackNext',
  'MediaTrackPrevious',
  'Caption',
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
];
