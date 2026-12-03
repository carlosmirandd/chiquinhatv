import { describe, expect, it } from 'vitest';
import type { PlayerStatus } from '../../state/events';
import {
  allowsSticky,
  badgeFor,
  isVideoStatus,
  mediaKeyResult,
  offersGoLive,
  offersUnmute,
  padDigits,
  parseStatus,
  pauseIntent,
  screenFor,
  sleepFadeFactor,
  soundIsOff,
} from './state';

const ALL: PlayerStatus[] = [
  'idle',
  'consent',
  'tuning',
  'playing',
  'paused',
  'blocked',
  'intermission',
  'error',
  'config-error',
  'off',
  'standby',
];

describe('screenFor (nothing over the YouTube player)', () => {
  it('never draws an own screen while the video is visible', () => {
    for (const status of ALL) {
      for (const hasPlayer of [true, false]) {
        if (isVideoStatus(status, hasPlayer)) expect(screenFor(status, hasPlayer)).toBeNull();
      }
    }
    expect(screenFor('playing', true)).toBeNull();
    expect(screenFor('paused', true)).toBeNull();
    expect(screenFor('tuning', true)).toBeNull();
  });

  it('shows a loading card only before the player exists', () => {
    expect(screenFor('tuning', false)).toBe('loading');
    expect(screenFor('idle', false)).toBe('loading');
    expect(screenFor('idle', true)).toBe('loading');
  });

  it('maps the stopped states to their screens', () => {
    expect(screenFor('consent', false)).toBe('consent');
    expect(screenFor('blocked', true)).toBe('blocked');
    expect(screenFor('error', true)).toBe('error');
    expect(screenFor('config-error', true)).toBe('config-error');
    expect(screenFor('standby', true)).toBe('standby');
    expect(screenFor('intermission', true)).toBe('intermission');
  });

  it('picks the off screen by power reason', () => {
    expect(screenFor('off', true, 'sleep')).toBe('off');
    expect(screenFor('off', true, 'manual')).toBe('off');
    expect(screenFor('off', true, undefined)).toBe('off');
    expect(screenFor('off', true, 'hold')).toBe('hold');
    expect(screenFor('off', false, 'bedtime')).toBe('bedtime');
    expect(screenFor('off', true, 'limit')).toBe('limit');
  });
});

describe('status helpers', () => {
  it('parses the data-status attribute defensively', () => {
    expect(parseStatus('playing')).toBe('playing');
    expect(parseStatus('config-error')).toBe('config-error');
    expect(parseStatus('weird')).toBe('idle');
    expect(parseStatus(undefined)).toBe('idle');
  });

  it('chooses the panel badge', () => {
    expect(badgeFor('playing')).toBe('live');
    expect(badgeFor('blocked')).toBe('live');
    expect(badgeFor('paused')).toBe('paused');
    expect(badgeFor('intermission')).toBe('break');
    expect(badgeFor('config-error')).toBe('nosignal');
    expect(badgeFor('consent')).toBeNull();
  });

  it('offers sound and "back to live" only when they make sense', () => {
    const muted = { muted: true, hadGesture: true };
    const noGesture = { muted: false, hadGesture: false };
    const on = { muted: false, hadGesture: true };
    expect(soundIsOff(muted)).toBe(true);
    expect(soundIsOff(noGesture)).toBe(true);
    expect(soundIsOff(on)).toBe(false);
    expect(offersUnmute('playing', muted)).toBe(true);
    expect(offersUnmute('playing', on)).toBe(false);
    expect(offersUnmute('off', muted)).toBe(false);
    expect(offersUnmute('consent', noGesture)).toBe(false);
    expect(offersGoLive('paused')).toBe(true);
    expect(offersGoLive('playing')).toBe(false);
  });

  it('lets only video-like states stick to the top', () => {
    expect(allowsSticky('playing')).toBe(true);
    expect(allowsSticky('standby')).toBe(true);
    expect(allowsSticky('consent')).toBe(false);
    expect(allowsSticky('off')).toBe(false);
  });
});

describe('sleep fade', () => {
  const at = 1_000_000;
  it('keeps full volume until the last 20 seconds, then fades linearly', () => {
    expect(sleepFadeFactor(at - 60_000, at)).toBe(1);
    expect(sleepFadeFactor(at - 20_000, at)).toBe(1);
    expect(sleepFadeFactor(at - 10_000, at)).toBeCloseTo(0.5);
    expect(sleepFadeFactor(at, at)).toBe(0);
    expect(sleepFadeFactor(at + 5000, at)).toBe(0);
  });
  it('handles a zero-length fade', () => {
    expect(sleepFadeFactor(at - 1, at, 0)).toBe(1);
    expect(sleepFadeFactor(at, at, 0)).toBe(0);
  });
});

describe('padDigits', () => {
  it('pads typed channel numbers to three places', () => {
    expect(padDigits('')).toBe('–––');
    expect(padDigits('1')).toBe('1––');
    expect(padDigits('10')).toBe('10–');
    expect(padDigits('101')).toBe('101');
    expect(padDigits('9001')).toBe('9001');
    expect(padDigits('4a')).toBe('4––');
  });
});

describe('Pause / Continue (the viewer can always pause; continuing rejoins live)', () => {
  it('pauses whatever video is on screen, and continues after a pause or a refused autoplay', () => {
    expect(pauseIntent('playing', true)).toBe('pause');
    expect(pauseIntent('tuning', true)).toBe('pause');
    expect(pauseIntent('paused', true)).toBe('resume');
    expect(pauseIntent('blocked', true)).toBe('resume');
  });

  it('offers nothing while our own screens replace the video', () => {
    expect(pauseIntent('tuning', false)).toBeNull();
    for (const status of [
      'idle',
      'consent',
      'off',
      'standby',
      'error',
      'config-error',
      'intermission',
    ] as const)
      expect(pauseIntent(status, true)).toBeNull();
  });

  it('offers it in every status where the video is visible', () => {
    for (const status of ALL) {
      for (const hasPlayer of [true, false]) {
        if (isVideoStatus(status, hasPlayer)) expect(pauseIntent(status, hasPlayer)).not.toBeNull();
      }
    }
  });
});

describe('media keys of remotes and keyboards', () => {
  it('pauses with Pause, rejoins live with Play, and toggles with Play/Pause', () => {
    expect(mediaKeyResult('pause', 'pause')).toBe('pause');
    expect(mediaKeyResult('toggle', 'pause')).toBe('pause');
    expect(mediaKeyResult('play', 'resume')).toBe('resume');
    expect(mediaKeyResult('toggle', 'resume')).toBe('resume');
  });

  it('shows what is on when the key has nothing to do (Play while playing, Pause while paused, TV off)', () => {
    expect(mediaKeyResult('play', 'pause')).toBe('info');
    expect(mediaKeyResult('pause', 'resume')).toBe('info');
    expect(mediaKeyResult('pause', null)).toBe('info');
    expect(mediaKeyResult('toggle', null)).toBe('info');
  });
});
