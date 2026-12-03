import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zonedToEpoch } from '../../core/time';
import { setLang } from '../../i18n';
import { absoluteWhen, namedControl, setLabelZone, sharedWhen } from './labels';
import { DEFAULT_CHANNEL_ZONE } from './timeZoneLogic';

const SP = 'America/Sao_Paulo';
/** 2026-12-03 (Thursday) 14:00 in São Paulo = 17:00 in Lisbon. */
const AIRING = zonedToEpoch(2026, 12, 3, 14 * 60, SP);

beforeEach(() => {
  // setLang() writes <html lang>.
  vi.stubGlobal('document', { documentElement: {} });
});

afterEach(() => {
  setLabelZone(DEFAULT_CHANNEL_ZONE);
  setLang('pt');
  vi.unstubAllGlobals();
});

describe('sharedWhen', () => {
  it("writes a shared airing on the channel's wall clock and names the zone, whatever the guide shows", () => {
    // The viewer reads the guide in "Meu horário" (Lisbon): the guide says 17:00…
    setLabelZone('Europe/Lisbon');
    expect(absoluteWhen(AIRING)).toContain('17:00');
    // …but the message that travels says 14:00 and which clock that is.
    const text = sharedWhen(AIRING, SP);
    expect(text).toContain('14:00');
    expect(text).not.toContain('17:00');
    expect(text).toContain('3 de dezembro');
    expect(text).toContain('Horário de Brasília');
  });

  it('speaks English too', () => {
    setLang('en');
    const text = sharedWhen(AIRING, SP);
    expect(text).toContain('14:00');
    expect(text).toContain('Brasília time');
  });
});

describe('namedControl', () => {
  it('starts the accessible name with the visible text (voice control: "click 2×", "click PT")', () => {
    for (const lang of ['pt', 'en'] as const) {
      setLang(lang);
      expect(namedControl('2×', 'Ampliada').startsWith('2×')).toBe(true);
      expect(namedControl('PT', 'Canais em português').startsWith('PT')).toBe(true);
      expect(namedControl('PT', 'Canais em português')).toContain('Canais em português');
    }
  });
});
