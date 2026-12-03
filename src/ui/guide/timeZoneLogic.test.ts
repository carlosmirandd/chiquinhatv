import { describe, expect, it } from 'vitest';
import { zonedToEpoch } from '../../core/time';
import {
  DEFAULT_CHANNEL_ZONE,
  guideChannelZone,
  labelZoneFor,
  normalizeAbbr,
  normalizeGuideTimeZone,
  offsetText,
  zoneAbbr,
  zoneCity,
  zoneDisplayName,
  zoneOffsetText,
  zonesDiffer,
} from './timeZoneLogic';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const SP = 'America/Sao_Paulo';
/** 2026-12-03 12:00 in São Paulo. */
const NOW = zonedToEpoch(2026, 12, 3, 12 * 60, SP);

describe('offsetText', () => {
  it('writes whole hours with a real minus sign', () => {
    expect(offsetText(-4 * HOUR)).toBe('UTC−4');
    expect(offsetText(-3 * HOUR)).toBe('UTC−3');
    expect(offsetText(9 * HOUR)).toBe('UTC+9');
  });

  it('keeps the minutes of half and quarter hour zones', () => {
    expect(offsetText(5.5 * HOUR)).toBe('UTC+5:30');
    expect(offsetText(-(3 * HOUR + 30 * MINUTE))).toBe('UTC−3:30');
    expect(offsetText(5 * HOUR + 45 * MINUTE)).toBe('UTC+5:45');
  });

  it('says UTC for a zero offset', () => {
    expect(offsetText(0)).toBe('UTC');
    expect(offsetText(-0)).toBe('UTC');
  });
});

describe('zoneOffsetText', () => {
  it('reads the offset of a zone at an instant (DST included)', () => {
    expect(zoneOffsetText(SP, NOW)).toBe('UTC−3');
    expect(zoneOffsetText('America/Manaus', NOW)).toBe('UTC−4');
    expect(zoneOffsetText('America/New_York', NOW)).toBe('UTC−5');
    expect(zoneOffsetText('America/New_York', Date.UTC(2026, 6, 1))).toBe('UTC−4');
    expect(zoneOffsetText('Asia/Kolkata', NOW)).toBe('UTC+5:30');
  });
});

describe('normalizeAbbr', () => {
  it('keeps real abbreviations', () => {
    expect(normalizeAbbr('BRT', -3 * HOUR)).toBe('BRT');
    expect(normalizeAbbr('EST', -5 * HOUR)).toBe('EST');
  });

  it('turns generic GMT/UTC offsets into the offset text', () => {
    expect(normalizeAbbr('GMT-3', -3 * HOUR)).toBe('UTC−3');
    expect(normalizeAbbr('GMT+5:30', 5.5 * HOUR)).toBe('UTC+5:30');
    expect(normalizeAbbr('GMT+00:00', 0)).toBe('UTC');
    expect(normalizeAbbr('UTC', 0)).toBe('UTC');
  });

  it('falls back to the offset when Intl has no name', () => {
    expect(normalizeAbbr(undefined, -4 * HOUR)).toBe('UTC−4');
    expect(normalizeAbbr('  ', -4 * HOUR)).toBe('UTC−4');
  });
});

describe('zoneAbbr', () => {
  it('never returns a raw GMT offset', () => {
    expect(zoneAbbr('UTC', NOW, 'en-US')).toBe('UTC');
    expect(zoneAbbr(SP, NOW, 'en-US')).not.toMatch(/^GMT/);
    expect(zoneAbbr('America/Manaus', NOW, 'pt-BR')).not.toMatch(/^GMT/);
  });
});

describe('zonesDiffer', () => {
  it('is false for the same zone', () => {
    expect(zonesDiffer(SP, SP, NOW)).toBe(false);
  });

  it('is false for zones that read the same wall clock (São Paulo and Salvador)', () => {
    expect(zonesDiffer(SP, 'America/Bahia', NOW)).toBe(false);
    expect(zonesDiffer(SP, 'America/Recife', NOW)).toBe(false);
  });

  it('is true when the offsets differ', () => {
    expect(zonesDiffer(SP, 'America/Manaus', NOW)).toBe(true);
    expect(zonesDiffer(SP, 'Europe/Lisbon', NOW)).toBe(true);
  });

  it('notices a DST change inside the days on offer', () => {
    // Lisbon and UTC share +0 in winter; Lisbon moves to +1 on 2026-03-29.
    expect(zonesDiffer('Europe/Lisbon', 'UTC', Date.UTC(2026, 0, 10))).toBe(false);
    expect(zonesDiffer('Europe/Lisbon', 'UTC', Date.UTC(2026, 2, 25))).toBe(true);
    expect(zonesDiffer('Europe/Lisbon', 'UTC', Date.UTC(2026, 2, 25), 2)).toBe(false);
  });

  it('is false (no toggle) when a zone is invalid', () => {
    expect(zonesDiffer(SP, 'Mars/Olympus_Mons', NOW)).toBe(false);
  });
});

describe('guideChannelZone', () => {
  it('picks the most common zone of the curated channels', () => {
    expect(
      guideChannelZone([{ timezone: SP }, { timezone: SP }, { timezone: 'Europe/Lisbon' }, { timezone: 'Europe/Lisbon', user: true }]),
    ).toBe(SP);
    expect(guideChannelZone([{ timezone: 'Europe/Lisbon' }])).toBe('Europe/Lisbon');
  });

  it("ignores the viewer's own channels (they are written in the viewer's zone)", () => {
    expect(guideChannelZone([{ timezone: SP }, { timezone: 'Asia/Tokyo', user: true }, { timezone: 'Asia/Tokyo', user: true }])).toBe(SP);
  });

  it('falls back to the default zone', () => {
    expect(guideChannelZone([])).toBe(DEFAULT_CHANNEL_ZONE);
    expect(guideChannelZone([{ timezone: 'Asia/Tokyo', user: true }])).toBe(DEFAULT_CHANNEL_ZONE);
    expect(DEFAULT_CHANNEL_ZONE).toBe(SP);
  });
});

describe('labelZoneFor / normalizeGuideTimeZone', () => {
  it('uses the device zone only when asked to', () => {
    expect(labelZoneFor('device', SP, 'America/Manaus')).toBe('America/Manaus');
    expect(labelZoneFor('channel', SP, 'America/Manaus')).toBe(SP);
  });

  it('treats unknown stored values as the channel zone', () => {
    expect(labelZoneFor('nope', SP, 'America/Manaus')).toBe(SP);
    expect(labelZoneFor(undefined, SP, 'America/Manaus')).toBe(SP);
    expect(normalizeGuideTimeZone('device')).toBe('device');
    expect(normalizeGuideTimeZone(42)).toBe('channel');
  });
});

describe('zoneDisplayName', () => {
  it('uses the given "Horário de Brasília" name for the Brasília zones', () => {
    expect(zoneDisplayName(SP, NOW, 'pt-BR', 'Horário de Brasília')).toBe('Horário de Brasília');
    expect(zoneDisplayName('America/Bahia', NOW, 'en-US', 'Brasília time')).toBe('Brasília time');
  });

  it('asks Intl for other zones', () => {
    const name = zoneDisplayName('America/New_York', NOW, 'en-US', 'Brasília time');
    expect(name).not.toBe('Brasília time');
    expect(name.length).toBeGreaterThan(2);
    expect(name).not.toMatch(/^GMT/);
  });

  it('falls back to the city of an unknown zone', () => {
    expect(zoneDisplayName('Mars/Olympus_Mons', NOW, 'pt-BR')).toBe('Olympus Mons');
    expect(zoneCity('America/Sao_Paulo')).toBe('Sao Paulo');
    expect(zoneCity('UTC')).toBe('UTC');
  });
});
