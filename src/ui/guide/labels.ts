/**
 * Localized labels of the guide (times, day names, relative starts, ARIA labels, time zone names).
 * Thin wrappers around Intl + i18n so every view says things the same way.
 *
 * Every time label is written in the *label zone*: the channels' own zone by default, or the device's when the viewer
 * picks "Meu horário" ("Meu fuso"). The guide sets it with setLabelZone() before each render; only labels follow it,
 * never the day tabs or the live position.
 */
import { formatClock, zonedParts } from '../../core/time';
import { locale, t, tx } from '../../i18n';
import type { Airing, Channel } from '../../types';
import { HOUR, MINUTE, dayOffsetOf, phaseOf, type DayRange } from './model';
import './strings';
import { DEFAULT_CHANNEL_ZONE, zoneAbbr, zoneDisplayName, zoneOffsetText } from './timeZoneLogic';

let labelTimeZone = DEFAULT_CHANNEL_ZONE;

/** Zone of every time label from now on (IANA id). */
export function setLabelZone(timeZone: string): void {
  labelTimeZone = timeZone;
}

export function labelZone(): string {
  return labelTimeZone;
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormat(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale()}|${JSON.stringify(options)}`;
  let f = dateFormatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale(), options);
    dateFormatters.set(key, f);
  }
  return f;
}

function capitalize(value: string): string {
  return value.charAt(0).toLocaleUpperCase(locale()) + value.slice(1);
}

/** Calendar date of a day tab as a UTC noon instant (formatting it never shifts the day). */
function dayDate(day: Pick<DayRange, 'year' | 'month' | 'day'>): Date {
  return new Date(Date.UTC(day.year, day.month - 1, day.day, 12));
}

/** "14:05" in the label zone. */
export function clock(ms: number): string {
  return formatClock(ms, locale(), labelTimeZone);
}

/**
 * Round-the-clock blocks (a 24/7 live stream) would read "00:00 – 00:00": say "Dia todo" instead, or
 * "24 h a partir de 03:00" when the channel's day does not start at the viewer's midnight.
 */
function allDayRange(start: number, end: number): string | null {
  if (end - start < 23 * HOUR) return null;
  const p = zonedParts(start, labelTimeZone);
  return p.hour === 0 && p.minute === 0 ? t('guide.allDay') : t('guide.allDayFrom', clock(start));
}

/** "14:00 – 15:30". */
export function timeRange(start: number, end: number): string {
  return allDayRange(start, end) ?? t('guide.range', clock(start), clock(end));
}

/** For screen readers: "14:00 a 15:30". */
export function spokenRange(start: number, end: number): string {
  return allDayRange(start, end) ?? t('guide.rangeSpoken', clock(start), clock(end));
}

/** "1 h 30 min", "45 min". */
export function spanLabel(ms: number): string {
  const total = Math.max(1, Math.round(ms / MINUTE));
  return t('guide.span', Math.floor(total / 60), total % 60);
}

/** Tab label: "Hoje", "Amanhã", "Sáb". */
export function dayShort(day: DayRange): string {
  if (day.offset === 0) return t('common.today');
  if (day.offset === 1) return t('common.tomorrow');
  if (day.offset === -1) return t('guide.yesterday');
  return capitalize(dateFormat({ weekday: 'short', timeZone: 'UTC' }).format(dayDate(day)).replace(/\.$/, ''));
}

/** "6 dez" / "Dec 6". */
export function dayNumber(day: Pick<DayRange, 'year' | 'month' | 'day'>): string {
  return dateFormat({ day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(dayDate(day))
    .replace(/\./g, '')
    .replace(/ de /g, ' ');
}

/** "Sábado, 6 de dezembro". */
export function dayLong(day: Pick<DayRange, 'year' | 'month' | 'day'>): string {
  return capitalize(dateFormat({ weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(dayDate(day)));
}

/** Relative day of an instant: "Hoje", "Amanhã", "Ontem", else "Sáb, 6 dez". */
export function relativeDay(ms: number, now: number): string {
  const offset = dayOffsetOf(ms, now, labelTimeZone);
  if (offset === 0) return t('common.today');
  if (offset === 1) return t('common.tomorrow');
  if (offset === -1) return t('guide.yesterday');
  const f = dateFormat({ weekday: 'short', day: 'numeric', month: 'short', timeZone: labelTimeZone });
  return capitalize(f.format(new Date(ms)).replace(/\./g, '').replace(/ de /g, ' '));
}

/** Absolute, for links that may be opened another day: "quinta-feira, 3 de dezembro às 14:00" (label zone). */
export function absoluteWhen(ms: number): string {
  return absoluteWhenIn(ms, labelTimeZone);
}

/** absoluteWhen() on the wall clock of an explicit zone. */
export function absoluteWhenIn(ms: number, timeZone: string): string {
  return dateFormat({
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).format(new Date(ms));
}

/**
 * For a message that travels without the guide's "horários em X" note (share): the channel's own wall clock, with
 * the zone named — "quinta-feira, 3 de dezembro às 14:00 (Horário de Brasília)".
 */
export function sharedWhen(ms: number, channelZone: string): string {
  return `${absoluteWhenIn(ms, channelZone)} (${zoneName(channelZone, ms)})`;
}

/** Accessible name of a short control that starts with its visible text ("2× — Ampliada"), for voice control. */
export function namedControl(visible: string, hint: string): string {
  return t('guide.named', visible, hint);
}

/** Name of a channel zone: "Horário de Brasília", else Intl's ("Eastern Time"). */
export function zoneName(timeZone: string, at: number): string {
  return zoneDisplayName(timeZone, at, locale(), t('guide.tz.brasilia'));
}

/** "UTC−3". */
export function zoneOffset(timeZone: string, at: number): string {
  return zoneOffsetText(timeZone, at);
}

/** The device's zone, for the toggle: "Meu horário (UTC−4)". */
export function myZoneName(timeZone: string, at: number): string {
  return t('guide.tz.mine', zoneOffsetText(timeZone, at));
}

/** Said once in the toolbar: "horários em BRT". */
export function zoneNote(timeZone: string, at: number): string {
  return t('guide.tz.note', zoneAbbr(timeZone, at, locale()));
}

/** "Amanhã às 14:00". */
export function when(ms: number, now: number): string {
  return t('guide.at', relativeDay(ms, now), clock(ms));
}

/** "Hoje · 14:00 – 15:30". */
export function whenRange(airing: { start: number; end: number }, now: number): string {
  return `${relativeDay(airing.start, now)} · ${timeRange(airing.start, airing.end)}`;
}

/** State of an airing in words: "No ar agora", "Começa em 12 min", "Amanhã às 14:00", "Já passou". */
export function phaseText(airing: { start: number; end: number }, now: number): string {
  const phase = phaseOf(airing, now);
  if (phase === 'live') return t('guide.phase.live');
  if (phase === 'past') return t('guide.phase.past');
  const ms = airing.start - now;
  if (ms < MINUTE) return t('guide.phase.instant');
  const minutes = Math.ceil(ms / MINUTE);
  if (minutes < 60) return t('guide.phase.soon', minutes);
  if (ms < 6 * HOUR) return t('guide.phase.hours', Math.floor(minutes / 60), minutes % 60);
  return capitalize(when(airing.start, now));
}

/** "faltam 12 min" */
export function remainingText(end: number, now: number): string {
  const minutes = Math.max(1, Math.ceil((end - now) / MINUTE));
  return t('guide.list.left', Math.floor(minutes / 60), minutes % 60);
}

export function channelName(channel: Channel): string {
  return tx(channel.name) || channel.id;
}

export function programTitle(airing: Airing): string {
  return tx(airing.program.title) || airing.programId;
}

/** "Canal 101 · Chiquinha Kids" */
export function channelLine(channel: Channel): string {
  return t('guide.detail.channel', channel.number, channelName(channel));
}

/** "Canal 101, Chiquinha Kids: Cantigas, 14:00 a 15:30, no ar agora" */
export function cellLabel(
  channel: Channel,
  airing: Airing,
  now: number,
  opts: { reminder?: boolean; cutStart?: boolean; cutEnd?: boolean } = {},
): string {
  const phase = phaseOf(airing, now);
  const extra: string[] = [];
  if (phase === 'live') extra.push(t('guide.cell.live'));
  else if (phase === 'past') extra.push(t('guide.cell.past'));
  if (opts.cutStart) extra.push(t('guide.cell.fromBefore'));
  if (opts.cutEnd) extra.push(t('guide.cell.continues'));
  if (opts.reminder) extra.push(t('guide.cell.reminder'));
  return t(
    'guide.cellLabel',
    channel.number,
    channelName(channel),
    programTitle(airing),
    spokenRange(airing.start, airing.end),
    extra.join(', '),
  );
}
