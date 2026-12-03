import { describe, expect, it } from 'vitest';
import {
  activeOverride,
  forward,
  inWindow,
  msUntilOff,
  nextOccurrence,
  nextTransition,
  overrideUntil,
  parseClock,
  phaseAt,
  phaseAtMinute,
  validateBedtime,
  type BedtimeTimes,
} from './bedtimeLogic';

const SP = 'America/Sao_Paulo'; // UTC−3, no DST
const NIGHT: BedtimeTimes = { windDownAt: '19:30', offAt: '20:30', wakeAt: '07:00' };
const at = (iso: string) => Date.parse(iso);
const m = (hhmm: string) => parseClock(hhmm)!;

describe('dial helpers', () => {
  it('parses HH:MM', () => {
    expect(parseClock('07:00')).toBe(420);
    expect(parseClock('7:05')).toBe(425);
    expect(parseClock('24:00')).toBe(0);
    expect(parseClock('25:00')).toBeNull();
    expect(parseClock('nope')).toBeNull();
    expect(parseClock(undefined)).toBeNull();
  });

  it('walks forward on a 24-hour dial', () => {
    expect(forward(m('20:30'), m('07:00'))).toBe(630);
    expect(forward(m('07:00'), m('20:30'))).toBe(810);
    expect(forward(100, 100)).toBe(0);
  });

  it('handles windows that cross midnight', () => {
    expect(inWindow(m('23:00'), m('20:30'), m('07:00'))).toBe(true);
    expect(inWindow(m('00:00'), m('20:30'), m('07:00'))).toBe(true);
    expect(inWindow(m('07:00'), m('20:30'), m('07:00'))).toBe(false); // end is exclusive
    expect(inWindow(m('20:30'), m('20:30'), m('07:00'))).toBe(true); // start is inclusive
    expect(inWindow(m('12:00'), m('20:30'), m('07:00'))).toBe(false);
    expect(inWindow(m('12:00'), m('12:00'), m('12:00'))).toBe(false); // empty window
  });
});

describe('phaseAtMinute', () => {
  it('follows wind-down → off → wake across midnight', () => {
    expect(phaseAtMinute(m('12:00'), NIGHT)).toBe('day');
    expect(phaseAtMinute(m('19:29'), NIGHT)).toBe('day');
    expect(phaseAtMinute(m('19:30'), NIGHT)).toBe('winddown');
    expect(phaseAtMinute(m('20:29'), NIGHT)).toBe('winddown');
    expect(phaseAtMinute(m('20:30'), NIGHT)).toBe('off');
    expect(phaseAtMinute(m('23:59'), NIGHT)).toBe('off');
    expect(phaseAtMinute(m('00:00'), NIGHT)).toBe('off');
    expect(phaseAtMinute(m('06:59'), NIGHT)).toBe('off');
    expect(phaseAtMinute(m('07:00'), NIGHT)).toBe('day');
  });

  it('works for a nap inside the same day', () => {
    const nap = { windDownAt: '13:00', offAt: '13:30', wakeAt: '15:00' };
    expect(phaseAtMinute(m('12:59'), nap)).toBe('day');
    expect(phaseAtMinute(m('13:15'), nap)).toBe('winddown');
    expect(phaseAtMinute(m('14:00'), nap)).toBe('off');
    expect(phaseAtMinute(m('15:00'), nap)).toBe('day');
  });

  it('works when the wind-down itself crosses midnight', () => {
    const late = { windDownAt: '23:30', offAt: '00:30', wakeAt: '08:00' };
    expect(phaseAtMinute(m('23:45'), late)).toBe('winddown');
    expect(phaseAtMinute(m('00:10'), late)).toBe('winddown');
    expect(phaseAtMinute(m('00:30'), late)).toBe('off');
    expect(phaseAtMinute(m('08:00'), late)).toBe('day');
  });

  it('has no wind-down when it starts at the off time', () => {
    const t = { windDownAt: '20:30', offAt: '20:30', wakeAt: '07:00' };
    expect(phaseAtMinute(m('20:29'), t)).toBe('day');
    expect(phaseAtMinute(m('20:30'), t)).toBe('off');
  });

  it('never turns the TV off with malformed times', () => {
    expect(phaseAtMinute(m('22:00'), { windDownAt: '19:30', offAt: 'x', wakeAt: '07:00' })).toBe('day');
  });
});

describe('validateBedtime', () => {
  it('accepts the usual evening routine and a nap', () => {
    expect(validateBedtime(NIGHT)).toBeNull();
    expect(validateBedtime({ windDownAt: '13:00', offAt: '13:30', wakeAt: '15:00' })).toBeNull();
    expect(validateBedtime({ windDownAt: '20:30', offAt: '20:30', wakeAt: '07:00' })).toBeNull();
  });

  it('rejects malformed, equal and out-of-order times', () => {
    expect(validateBedtime({ ...NIGHT, offAt: '' })).toBe('invalid');
    expect(validateBedtime({ ...NIGHT, wakeAt: '20:30' })).toBe('same');
    expect(validateBedtime({ windDownAt: '20:00', offAt: '19:00', wakeAt: '07:00' })).toBe('order');
    // The wake time falls inside the wind-down window.
    expect(validateBedtime({ windDownAt: '19:30', offAt: '20:30', wakeAt: '20:00' })).toBe('order');
    // No daytime left at all.
    expect(validateBedtime({ windDownAt: '07:00', offAt: '20:30', wakeAt: '07:00' })).toBe('order');
  });
});

describe('zoned instants', () => {
  it('computes the phase in the viewer timezone', () => {
    expect(phaseAt(at('2026-12-03T19:55:00-03:00'), NIGHT, SP)).toBe('winddown');
    expect(phaseAt(at('2026-12-03T23:10:00-03:00'), NIGHT, SP)).toBe('off');
    expect(phaseAt(at('2026-12-04T09:00:00-03:00'), NIGHT, SP)).toBe('day');
    // Same instant, viewer in Lisbon (UTC+0): 22:55 local → off.
    expect(phaseAt(at('2026-12-03T19:55:00-03:00'), NIGHT, 'Europe/Lisbon')).toBe('off');
  });

  it('finds the next occurrence of a wall-clock time', () => {
    expect(nextOccurrence(at('2026-12-03T18:00:00-03:00'), '19:30', SP)).toBe(at('2026-12-03T19:30:00-03:00'));
    expect(nextOccurrence(at('2026-12-03T21:00:00-03:00'), '07:00', SP)).toBe(at('2026-12-04T07:00:00-03:00'));
    // Strictly after: at exactly 20:30 the next 20:30 is tomorrow.
    expect(nextOccurrence(at('2026-12-03T20:30:00-03:00'), '20:30', SP)).toBe(at('2026-12-04T20:30:00-03:00'));
    // Month and year boundaries.
    expect(nextOccurrence(at('2026-12-31T22:00:00-03:00'), '07:00', SP)).toBe(at('2027-01-01T07:00:00-03:00'));
    expect(nextOccurrence(at('2026-12-03T18:00:00-03:00'), 'bad', SP)).toBeNull();
  });

  it('is DST-safe', () => {
    // New York springs forward on 2026-03-08 (EST −5 → EDT −4).
    expect(nextOccurrence(at('2026-03-07T21:00:00-05:00'), '07:00', 'America/New_York')).toBe(at('2026-03-08T07:00:00-04:00'));
  });

  it('finds the next phase change', () => {
    expect(nextTransition(at('2026-12-03T18:00:00-03:00'), NIGHT, SP)).toEqual({ at: at('2026-12-03T19:30:00-03:00'), phase: 'winddown' });
    expect(nextTransition(at('2026-12-03T20:00:00-03:00'), NIGHT, SP)).toEqual({ at: at('2026-12-03T20:30:00-03:00'), phase: 'off' });
    expect(nextTransition(at('2026-12-03T21:00:00-03:00'), NIGHT, SP)).toEqual({ at: at('2026-12-04T07:00:00-03:00'), phase: 'day' });
    expect(nextTransition(at('2026-12-04T02:00:00-03:00'), NIGHT, SP)).toEqual({ at: at('2026-12-04T07:00:00-03:00'), phase: 'day' });
    // Without a wind-down the next change after the day goes straight to off.
    const noWind = { windDownAt: '20:30', offAt: '20:30', wakeAt: '07:00' };
    expect(nextTransition(at('2026-12-03T18:00:00-03:00'), noWind, SP)).toEqual({ at: at('2026-12-03T20:30:00-03:00'), phase: 'off' });
  });

  it('counts down to the off time', () => {
    expect(msUntilOff(at('2026-12-03T20:25:00-03:00'), NIGHT, SP)).toBe(5 * 60_000);
    expect(msUntilOff(at('2026-12-03T21:00:00-03:00'), NIGHT, SP)).toBeNull();
  });
});

describe('parent override', () => {
  it('lasts until the next wake time', () => {
    expect(overrideUntil(at('2026-12-03T20:45:00-03:00'), NIGHT, SP)).toBe(at('2026-12-04T07:00:00-03:00'));
    expect(overrideUntil(at('2026-12-04T02:00:00-03:00'), NIGHT, SP)).toBe(at('2026-12-04T07:00:00-03:00'));
    const now = at('2026-12-03T20:45:00-03:00');
    expect(overrideUntil(now, { ...NIGHT, wakeAt: '??' }, SP)).toBe(now + 12 * 3_600_000);
  });

  it('validates the stored override', () => {
    const now = at('2026-12-03T21:00:00-03:00');
    const until = at('2026-12-04T07:00:00-03:00');
    expect(activeOverride({ until }, now)).toBe(until);
    expect(activeOverride({ until }, until)).toBeNull(); // expired at the wake time
    expect(activeOverride({ until: now + 40 * 3_600_000 }, now)).toBeNull();
    expect(activeOverride({ until: 'x' }, now)).toBeNull();
    expect(activeOverride(null, now)).toBeNull();
  });
});
