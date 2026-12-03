/**
 * "Meu fuso": which time zone the guide's labels use (DOM-free, unit-tested in timeZoneLogic.test.ts).
 *
 * Every channel is scheduled in its own IANA zone (the curated ones in America/Sao_Paulo). The guide's day tabs and
 * the live position always follow that zone; the viewer may only choose the zone of the *labels*: the channels' own
 * ("Horário de Brasília", the default) or the device's ("Meu horário (UTC−4)"). The choice is only offered when the
 * two zones actually show different wall clocks.
 */
import { tzOffset } from '../../core/time';
import type { AppState } from '../../state/store';
import type { Channel } from '../../types';

export type GuideTimeZone = AppState['guideTimeZone'];

/** Zone of the curated channels, used until the grade is loaded (or if it only has the viewer's own channels). */
export const DEFAULT_CHANNEL_ZONE = 'America/Sao_Paulo';

/** IANA zones whose official name is "Horário de Brasília" (UTC−3, no DST since 2019). */
export const BRASILIA_ZONES: ReadonlySet<string> = new Set([
  'America/Sao_Paulo',
  'America/Bahia',
  'America/Belem',
  'America/Fortaleza',
  'America/Maceio',
  'America/Recife',
  'America/Araguaina',
  'America/Santarem',
]);

const DAY = 86_400_000;
const MINUTE = 60_000;

export function normalizeGuideTimeZone(value: unknown): GuideTimeZone {
  return value === 'device' ? 'device' : 'channel';
}

/**
 * The guide's reference zone: the most common zone among the curated channels. The viewer's own channels are
 * left out (they are written in the viewer's zone), so creating one never moves the day tabs.
 */
export function guideChannelZone(channels: readonly Pick<Channel, 'timezone' | 'user'>[]): string {
  const counts = new Map<string, number>();
  for (const c of channels) {
    if (c.user || !c.timezone) continue;
    counts.set(c.timezone, (counts.get(c.timezone) ?? 0) + 1);
  }
  let best = DEFAULT_CHANNEL_ZONE;
  let max = 0;
  for (const [zone, n] of counts) {
    if (n > max) {
      best = zone;
      max = n;
    }
  }
  return best;
}

/** Zone of the time labels for a preference (anything unknown means the channel zone). */
export function labelZoneFor(pref: unknown, channelZone: string, deviceZone: string): string {
  return normalizeGuideTimeZone(pref) === 'device' ? deviceZone : channelZone;
}

function offsetAt(at: number, timeZone: string): number | null {
  try {
    return tzOffset(at, timeZone);
  } catch {
    return null;
  }
}

/**
 * True when the two zones read different wall clocks at some point between `now` and `days` days later (the days
 * the guide offers). Same offset all along (e.g. São Paulo and Salvador) = nothing worth a toggle.
 */
export function zonesDiffer(a: string, b: string, now: number, days = 7): boolean {
  if (a === b) return false;
  for (let i = 0; i <= days; i++) {
    const t = now + i * DAY;
    const x = offsetAt(t, a);
    const y = offsetAt(t, b);
    if (x === null || y === null) return false;
    if (x !== y) return true;
  }
  return false;
}

/** "UTC−4", "UTC+5:30", "UTC" (with a real minus sign, as in print). */
export function offsetText(offsetMs: number): string {
  const total = Math.round(offsetMs / MINUTE);
  if (!total) return 'UTC';
  const abs = Math.abs(total);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${total < 0 ? '−' : '+'}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/** Offset text of a zone at an instant ("UTC−3"). */
export function zoneOffsetText(timeZone: string, at: number): string {
  return offsetText(offsetAt(at, timeZone) ?? 0);
}

const GENERIC_OFFSET = /^(?:GMT|UTC)(?:\s*[+\-−]\s*\d{1,2}(?::?\d{2})?)?$/i;

/** An Intl abbreviation ("BRT", "EST") as is; generic ones ("GMT-3", "GMT+0") become offsetText ("UTC−3"). */
export function normalizeAbbr(raw: string | undefined | null, offsetMs: number): string {
  const value = raw?.trim();
  return !value || GENERIC_OFFSET.test(value) ? offsetText(offsetMs) : value;
}

const nameFormatters = new Map<string, Intl.DateTimeFormat | null>();

function zoneNamePart(timeZone: string, at: number, locale: string, style: 'short' | 'long' | 'longGeneric'): string | undefined {
  const key = `${locale}|${timeZone}|${style}`;
  let f = nameFormatters.get(key);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: style });
    } catch {
      f = null;
    }
    nameFormatters.set(key, f);
  }
  return f?.formatToParts(new Date(at)).find((p) => p.type === 'timeZoneName')?.value;
}

/** Localized abbreviation of a zone at an instant: "BRT", "EST", else "UTC−3". */
export function zoneAbbr(timeZone: string, at: number, locale: string): string {
  return normalizeAbbr(zoneNamePart(timeZone, at, locale, 'short'), offsetAt(at, timeZone) ?? 0);
}

/** "America/Sao_Paulo" → "Sao Paulo". */
export function zoneCity(timeZone: string): string {
  return (timeZone.split('/').pop() ?? timeZone).replace(/_/g, ' ');
}

/**
 * Human name of a zone: `brasilia` (the localized "Horário de Brasília") for the Brasília zones, else Intl's
 * generic name ("Eastern Time"), else the city of the IANA id.
 */
export function zoneDisplayName(timeZone: string, at: number, locale: string, brasilia?: string): string {
  if (brasilia && BRASILIA_ZONES.has(timeZone)) return brasilia;
  const name = zoneNamePart(timeZone, at, locale, 'longGeneric') ?? zoneNamePart(timeZone, at, locale, 'long');
  return name && !GENERIC_OFFSET.test(name) ? name : zoneCity(timeZone);
}
