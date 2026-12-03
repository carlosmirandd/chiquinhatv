import { afterEach, describe, expect, it } from 'vitest';
import {
  describeAction,
  normalizeKey,
  setSingleCharacterShortcuts,
  singleCharacterShortcuts,
  singleCharacterShortcutsWanted,
} from './keys';

describe('normalizeKey — PC keyboard', () => {
  it('maps arrows, Enter, Escape and Backspace', () => {
    expect(normalizeKey({ key: 'ArrowUp', keyCode: 38 })).toEqual({ type: 'arrow', dir: 'up' });
    expect(normalizeKey({ key: 'ArrowLeft', keyCode: 37 })).toEqual({ type: 'arrow', dir: 'left' });
    expect(normalizeKey({ key: 'Enter', keyCode: 13 })).toEqual({ type: 'enter' });
    expect(normalizeKey({ key: 'Escape', keyCode: 27 })).toEqual({ type: 'back' });
    expect(normalizeKey({ key: 'Backspace', keyCode: 8 })).toEqual({ type: 'backspace' });
  });

  it('maps letter shortcuts case-insensitively and "?" to help', () => {
    expect(normalizeKey({ key: 'm', keyCode: 77 })).toEqual({ type: 'mute' });
    expect(normalizeKey({ key: 'M', keyCode: 77, shiftKey: true })).toEqual({ type: 'mute' });
    expect(normalizeKey({ key: 'c' })).toEqual({ type: 'captions' });
    expect(normalizeKey({ key: 'f' })).toEqual({ type: 'fullscreen' });
    expect(normalizeKey({ key: 'i' })).toEqual({ type: 'info' });
    expect(normalizeKey({ key: 'g' })).toEqual({ type: 'guide' });
    expect(normalizeKey({ key: 'r' })).toEqual({ type: 'random' });
    expect(normalizeKey({ key: '?', keyCode: 191, shiftKey: true })).toEqual({ type: 'help' });
  });

  it('reads digits from the main row and the numpad', () => {
    expect(normalizeKey({ key: '7', code: 'Digit7', keyCode: 55 })).toEqual({ type: 'digit', digit: 7 });
    expect(normalizeKey({ key: '0', code: 'Numpad0', keyCode: 96 })).toEqual({ type: 'digit', digit: 0 });
  });

  it('treats PageUp/PageDown as non-dedicated channel keys (CH+ = next number)', () => {
    expect(normalizeKey({ key: 'PageUp', keyCode: 33 })).toEqual({
      type: 'channel',
      delta: 1,
      dedicated: false,
    });
    expect(normalizeKey({ key: 'PageDown', keyCode: 34 })).toEqual({
      type: 'channel',
      delta: -1,
      dedicated: false,
    });
  });

  it('never takes over browser/OS shortcuts', () => {
    expect(normalizeKey({ key: 'f', ctrlKey: true })).toBeNull();
    expect(normalizeKey({ key: 'r', metaKey: true })).toBeNull();
    expect(normalizeKey({ key: 'ArrowLeft', altKey: true })).toBeNull();
    expect(normalizeKey({ key: '1', ctrlKey: true })).toBeNull();
  });

  it('allows AltGr (Ctrl+Alt) only for printable characters', () => {
    expect(normalizeKey({ key: '?', ctrlKey: true, altKey: true })).toEqual({ type: 'help' });
    expect(normalizeKey({ key: 'Escape', ctrlKey: true, altKey: true })).toBeNull();
  });

  it('ignores other printable characters and unrelated named keys', () => {
    expect(normalizeKey({ key: 'x', keyCode: 88 })).toBeNull();
    expect(normalizeKey({ key: ' ', keyCode: 32 })).toBeNull();
    expect(normalizeKey({ key: '!', keyCode: 49, shiftKey: true })).toBeNull();
    expect(normalizeKey({ key: 'Tab', keyCode: 9 })).toBeNull();
    expect(normalizeKey({ key: 'Shift', keyCode: 16 })).toBeNull();
  });
});

describe('normalizeKey — Samsung Tizen', () => {
  it('reads the proprietary keyCodes', () => {
    expect(normalizeKey({ key: 'XF86Back', keyCode: 10009 })).toEqual({ type: 'back' });
    expect(normalizeKey({ key: 'Unidentified', keyCode: 10009 })).toEqual({ type: 'back' });
    expect(normalizeKey({ keyCode: 427 })).toEqual({ type: 'channel', delta: 1, dedicated: true });
    expect(normalizeKey({ keyCode: 428 })).toEqual({ type: 'channel', delta: -1, dedicated: true });
    expect(normalizeKey({ keyCode: 457 })).toEqual({ type: 'info' });
    expect(normalizeKey({ keyCode: 458 })).toEqual({ type: 'guide' });
    expect(normalizeKey({ keyCode: 10190 })).toEqual({ type: 'previousChannel' });
    expect(normalizeKey({ keyCode: 10252 })).toEqual({ type: 'playPause' });
  });

  it('reads the colour keys', () => {
    expect(normalizeKey({ keyCode: 403 })).toEqual({ type: 'color', color: 'red' });
    expect(normalizeKey({ keyCode: 404 })).toEqual({ type: 'color', color: 'green' });
    expect(normalizeKey({ keyCode: 405 })).toEqual({ type: 'color', color: 'yellow' });
    expect(normalizeKey({ keyCode: 406 })).toEqual({ type: 'color', color: 'blue' });
    expect(normalizeKey({ key: 'ColorF0Red', keyCode: 403 })).toEqual({ type: 'color', color: 'red' });
  });

  it('reads XF86 key names too', () => {
    expect(normalizeKey({ key: 'XF86RaiseChannel' })).toEqual({ type: 'channel', delta: 1, dedicated: true });
    expect(normalizeKey({ key: 'XF86Info' })).toEqual({ type: 'info' });
  });
});

describe('normalizeKey — LG webOS', () => {
  it('reads Back (461) and CH± (PageUp/PageDown)', () => {
    expect(normalizeKey({ key: 'GoBack', keyCode: 461 })).toEqual({ type: 'back' });
    expect(normalizeKey({ key: 'Unidentified', keyCode: 461 })).toEqual({ type: 'back' });
    expect(normalizeKey({ key: '', keyCode: 33 })).toEqual({ type: 'channel', delta: 1, dedicated: false });
    expect(normalizeKey({ key: '', keyCode: 34 })).toEqual({ type: 'channel', delta: -1, dedicated: false });
  });
});

describe('normalizeKey — Android TV / Fire TV', () => {
  it('reads the W3C key names', () => {
    expect(normalizeKey({ key: 'GoBack' })).toEqual({ type: 'back' });
    expect(normalizeKey({ key: 'BrowserBack', keyCode: 166 })).toEqual({ type: 'back' });
    expect(normalizeKey({ key: 'ChannelUp' })).toEqual({ type: 'channel', delta: 1, dedicated: true });
    expect(normalizeKey({ key: 'ChannelDown' })).toEqual({ type: 'channel', delta: -1, dedicated: true });
    expect(normalizeKey({ key: 'MediaPlayPause', keyCode: 179 })).toEqual({ type: 'playPause' });
    expect(normalizeKey({ key: 'MediaLast' })).toEqual({ type: 'previousChannel' });
    expect(normalizeKey({ key: 'Guide' })).toEqual({ type: 'guide' });
    expect(normalizeKey({ key: 'Info' })).toEqual({ type: 'info' });
    expect(normalizeKey({ key: 'ColorF3Blue' })).toEqual({ type: 'color', color: 'blue' });
  });

  it('accepts Select/Accept as OK', () => {
    expect(normalizeKey({ key: 'Select' })).toEqual({ type: 'enter' });
    expect(normalizeKey({ key: 'Accept' })).toEqual({ type: 'enter' });
  });
});

describe('normalizeKey — old TV browsers (keyCode only)', () => {
  it('falls back to keyCodes and codes when `key` is missing', () => {
    expect(normalizeKey({ keyCode: 38 })).toEqual({ type: 'arrow', dir: 'up' });
    expect(normalizeKey({ keyCode: 13 })).toEqual({ type: 'enter' });
    expect(normalizeKey({ keyCode: 27 })).toEqual({ type: 'back' });
    expect(normalizeKey({ keyCode: 52 })).toEqual({ type: 'digit', digit: 4 });
    expect(normalizeKey({ keyCode: 101 })).toEqual({ type: 'digit', digit: 5 });
    expect(normalizeKey({ key: 'Unidentified', code: 'Digit9' })).toEqual({ type: 'digit', digit: 9 });
    expect(normalizeKey({ which: 77 })).toEqual({ type: 'mute' });
    expect(normalizeKey({ keyCode: 191, shiftKey: true })).toEqual({ type: 'help' });
  });

  it('does not use generic keyCodes when a named key is present', () => {
    // A named key we do not map must not be reinterpreted through its keyCode.
    expect(normalizeKey({ key: 'F2', keyCode: 113 })).toBeNull();
  });
});

describe('describeAction', () => {
  it('gives short labels for the key tester', () => {
    expect(describeAction(null)).toBe('—');
    expect(describeAction({ type: 'arrow', dir: 'left' })).toBe('arrow:left');
    expect(describeAction({ type: 'digit', digit: 3 })).toBe('digit:3');
    expect(describeAction({ type: 'channel', delta: -1, dedicated: false })).toBe('channel:-1 (page)');
    expect(describeAction({ type: 'color', color: 'yellow' })).toBe('color:yellow');
    expect(describeAction({ type: 'mute' })).toBe('mute');
  });
});

describe('normalizeKey — single-character shortcuts off (WCAG 2.1.4)', () => {
  const off = { singleCharacter: false };

  afterEach(() => setSingleCharacterShortcuts(true));

  it('ignores letters, digits and "?" so dictation and stray keys do nothing', () => {
    for (const key of ['m', 'M', 'c', 'f', 'i', 'g', 'r', '?', '0', '7']) {
      expect(normalizeKey({ key }, off)).toBeNull();
    }
    expect(normalizeKey({ key: '7', code: 'Digit7', keyCode: 55 }, off)).toBeNull();
    expect(normalizeKey({ key: '?', ctrlKey: true, altKey: true }, off)).toBeNull();
  });

  it('also ignores them on browsers that only give a keyCode', () => {
    expect(normalizeKey({ keyCode: 52 }, off)).toBeNull();
    expect(normalizeKey({ keyCode: 101 }, off)).toBeNull();
    expect(normalizeKey({ key: 'Unidentified', code: 'Digit9' }, off)).toBeNull();
    expect(normalizeKey({ which: 77 }, off)).toBeNull();
    expect(normalizeKey({ keyCode: 82 }, off)).toBeNull();
    expect(normalizeKey({ keyCode: 191, shiftKey: true }, off)).toBeNull();
  });

  it('keeps arrows, Enter, Escape, Backspace, PageUp/PageDown, media and remote keys', () => {
    expect(normalizeKey({ key: 'ArrowUp', keyCode: 38 }, off)).toEqual({ type: 'arrow', dir: 'up' });
    expect(normalizeKey({ key: 'Enter', keyCode: 13 }, off)).toEqual({ type: 'enter' });
    expect(normalizeKey({ key: 'Escape', keyCode: 27 }, off)).toEqual({ type: 'back' });
    expect(normalizeKey({ key: 'Backspace', keyCode: 8 }, off)).toEqual({ type: 'backspace' });
    expect(normalizeKey({ key: 'PageUp', keyCode: 33 }, off)).toEqual({
      type: 'channel',
      delta: 1,
      dedicated: false,
    });
    expect(normalizeKey({ key: '', keyCode: 34 }, off)).toEqual({
      type: 'channel',
      delta: -1,
      dedicated: false,
    });
    expect(normalizeKey({ keyCode: 38 }, off)).toEqual({ type: 'arrow', dir: 'up' });
    expect(normalizeKey({ key: 'MediaPlayPause', keyCode: 179 }, off)).toEqual({ type: 'playPause' });
    expect(normalizeKey({ key: 'ChannelUp' }, off)).toEqual({ type: 'channel', delta: 1, dedicated: true });
    expect(normalizeKey({ keyCode: 10009 }, off)).toEqual({ type: 'back' });
    expect(normalizeKey({ keyCode: 457 }, off)).toEqual({ type: 'info' });
    expect(normalizeKey({ keyCode: 403 }, off)).toEqual({ type: 'color', color: 'red' });
    expect(normalizeKey({ key: 'Guide' }, off)).toEqual({ type: 'guide' });
  });

  it('follows the app-wide switch when no option is passed', () => {
    expect(singleCharacterShortcuts()).toBe(true);
    setSingleCharacterShortcuts(false);
    expect(singleCharacterShortcuts()).toBe(false);
    expect(normalizeKey({ key: 'm' })).toBeNull();
    expect(normalizeKey({ key: '5' })).toBeNull();
    expect(normalizeKey({ key: 'ArrowDown' })).toEqual({ type: 'arrow', dir: 'down' });
    // An explicit option wins over the switch.
    expect(normalizeKey({ key: 'm' }, { singleCharacter: true })).toEqual({ type: 'mute' });
    setSingleCharacterShortcuts(true);
    expect(normalizeKey({ key: 'm' })).toEqual({ type: 'mute' });
  });

  it('is on by default, and always on in TV mode (remote number keys arrive as plain digits)', () => {
    expect(singleCharacterShortcutsWanted({ singleKeyShortcuts: true, tvMode: false })).toBe(true);
    expect(singleCharacterShortcutsWanted({ singleKeyShortcuts: false, tvMode: false })).toBe(false);
    expect(singleCharacterShortcutsWanted({ singleKeyShortcuts: false, tvMode: true })).toBe(true);
  });
});

describe('normalizeKey — Play and Pause keys', () => {
  it('tells a Play-only or Pause-only key from the Play/Pause toggle', () => {
    expect(normalizeKey({ key: 'MediaPause', keyCode: 19 })).toEqual({ type: 'playPause', only: 'pause' });
    expect(normalizeKey({ key: 'Pause', keyCode: 19 })).toEqual({ type: 'playPause', only: 'pause' });
    expect(normalizeKey({ keyCode: 19 })).toEqual({ type: 'playPause', only: 'pause' });
    expect(normalizeKey({ key: 'XF86AudioPause' })).toEqual({ type: 'playPause', only: 'pause' });
    expect(normalizeKey({ key: 'MediaPlay', keyCode: 415 })).toEqual({ type: 'playPause', only: 'play' });
    expect(normalizeKey({ keyCode: 415 })).toEqual({ type: 'playPause', only: 'play' });
    expect(normalizeKey({ key: 'MediaPlayPause' })).toEqual({ type: 'playPause' });
    expect(normalizeKey({ keyCode: 10252 })).toEqual({ type: 'playPause' });
  });

  it('labels them for the key tester', () => {
    expect(describeAction({ type: 'playPause' })).toBe('playPause');
    expect(describeAction({ type: 'playPause', only: 'pause' })).toBe('playPause:pause');
  });
});
