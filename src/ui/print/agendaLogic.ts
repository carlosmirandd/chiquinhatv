/**
 * Printable day agenda — the pure part (DOM-free, unit-tested in agendaLogic.test.ts).
 *
 * The rows come from the scheduler exactly like the guide's: the airings of one calendar date of the channel, in
 * the channel's own time zone (`airingsForDate`). The print always uses that zone, whatever the guide's "Meu fuso"
 * preference, so every label here is the channel's wall clock ("HH:MM", the same in every language).
 *
 * The kids variant keeps only what airs between waking up and bedtime (`kidsWindow`), clipped to that window.
 */
import { airingsForDate, airingsInRange, pickText, type Programs } from '../../core/schedule';
import { addDays, parseHHMM, zonedParts, zonedToEpoch } from '../../core/time';
import type { BedtimeSettings } from '../../state/store';
import type { Airing, Channel, Lang } from '../../types';

/** Longest description printed under a title (the print is a list, not the detail sheet). */
export const DESCRIPTION_MAX = 140;
/** Kids window when the bedtime settings are missing or malformed. */
export const DEFAULT_WAKE = '07:00';
export const DEFAULT_BEDTIME = '20:30';

const DAY_MIN = 1440;

export interface AgendaDate {
  year: number;
  month: number;
  day: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

export interface AgendaRow {
  programId: string;
  /** Epoch ms (clipped to the kids window, if any). */
  start: number;
  end: number;
  /** "HH:MM" in the channel's zone. */
  startLabel: string;
  endLabel: string;
  /** The block covers the whole day (e.g. a 24/7 live stream). */
  allDay: boolean;
  title: string;
  /** Short description ("" when the program has none). */
  description: string;
  /** YouTube creator credited for the program ("" when unknown). */
  creator: string;
}

export interface Agenda {
  channelId: string;
  number: number;
  name: string;
  /** IANA zone of every label (the channel's). */
  timeZone: string;
  date: AgendaDate;
  rows: AgendaRow[];
}

export interface AgendaWindow {
  /** Epoch ms (inclusive). */
  from: number;
  /** Epoch ms (exclusive). */
  to: number;
}

export interface AgendaInput {
  channel: Channel;
  programs: Programs;
  now: number;
  /** 0 = today in the channel's zone, 1 = tomorrow… (negative = past days). */
  dayOffset?: number;
  lang: Lang;
  /** Kids variant: only what airs inside this window, clipped to it. */
  window?: AgendaWindow | null;
  descriptionMax?: number;
}

/** Calendar date `dayOffset` days after today, in `timeZone`. */
export function agendaDate(now: number, dayOffset: number, timeZone: string): AgendaDate {
  const today = zonedParts(now, timeZone);
  return addDays(today.year, today.month, today.day, Math.trunc(dayOffset) || 0);
}

/** Days between today (in `timeZone`) and a "YYYY-MM-DD" date key (an airing's own date); 0 if malformed. */
export function dayOffsetOfKey(dateKey: string, now: number, timeZone: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return 0;
  const today = zonedParts(now, timeZone);
  const diff = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - Date.UTC(today.year, today.month - 1, today.day);
  return Math.round(diff / 86_400_000);
}

/** "07:05" on the wall clock of `timeZone`. */
export function wallClock(ms: number, timeZone: string): string {
  const p = zonedParts(ms, timeZone);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** Collapse whitespace and cut at a word boundary with "…". */
export function shortText(text: string, max = DESCRIPTION_MAX): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, Math.max(1, max - 1));
  const space = cut.lastIndexOf(' ');
  const head = space >= max * 0.6 ? cut.slice(0, space) : cut;
  return `${head.replace(/[\s,.;:–—-]+$/, '')}…`;
}

/** "https://user.github.io/chiquinhatv/" → "user.github.io/chiquinhatv" (printed, not linked). */
export function displayUrl(href: string): string {
  return href
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '');
}

function row(a: Airing, start: number, end: number, day: AgendaWindow, timeZone: string, lang: Lang, max: number): AgendaRow {
  return {
    programId: a.programId,
    start,
    end,
    startLabel: wallClock(start, timeZone),
    endLabel: wallClock(end, timeZone),
    allDay: start <= day.from && end >= day.to,
    title: pickText(a.program.title, lang).trim() || a.programId,
    description: shortText(pickText(a.program.description, lang), max),
    creator: a.program.creator?.trim() ?? '',
  };
}

/** The agenda of one channel for one day (or, with `window`, for that part of the day). */
export function buildAgenda(input: AgendaInput): Agenda {
  const { channel, programs, lang } = input;
  const timeZone = channel.timezone;
  const date = agendaDate(input.now, input.dayOffset ?? 0, timeZone);
  const next = addDays(date.year, date.month, date.day, 1);
  const day: AgendaWindow = {
    from: zonedToEpoch(date.year, date.month, date.day, 0, timeZone),
    to: zonedToEpoch(next.year, next.month, next.day, 0, timeZone),
  };
  const clip = input.window ?? null;
  const max = input.descriptionMax ?? DESCRIPTION_MAX;

  const airings = clip ? airingsInRange(channel, programs, clip.from, clip.to) : airingsForDate(channel, programs, date.year, date.month, date.day);
  const rows: AgendaRow[] = [];
  for (const a of airings) {
    const start = clip ? Math.max(a.start, clip.from) : a.start;
    const end = clip ? Math.min(a.end, clip.to) : a.end;
    if (end <= start) continue;
    const last = rows[rows.length - 1];
    // One block per program: the same program going on across midnight is one card, not two.
    if (last && last.programId === a.programId && last.end === start) {
      last.end = end;
      last.endLabel = wallClock(end, timeZone);
      last.allDay = last.start <= day.from && end >= day.to;
      continue;
    }
    rows.push(row(a, start, end, day, timeZone, lang, max));
  }

  return {
    channelId: channel.id,
    number: channel.number,
    name: pickText(channel.name, lang).trim() || channel.id,
    timeZone,
    date,
    rows,
  };
}

/** "HH:MM" → minute of the dial (0…1439), or null when malformed. */
function dial(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  try {
    return parseHHMM(value) % DAY_MIN;
  } catch {
    return null;
  }
}

/** Minutes walking forward on the dial from `from` to `to` (0…1439). */
function forward(from: number, to: number): number {
  return (((to - from) % DAY_MIN) + DAY_MIN) % DAY_MIN;
}

/**
 * Kids variant: the part of `date` between waking up and bedtime, as instants. The bedtime settings are wall-clock
 * times of the viewer (like the kids bedtime itself), hence `timeZone` is the viewer's. With bedtime on and a
 * wind-down period, the channel gives way to the lullaby channel at `windDownAt`, so the child's day ends there.
 * Bedtime may fall after midnight (wake 07:00, bed 00:30 → the window ends the next day).
 */
export function kidsWindow(
  date: Pick<AgendaDate, 'year' | 'month' | 'day'>,
  bedtime: Partial<BedtimeSettings> | null | undefined,
  timeZone: string,
): AgendaWindow {
  let wake = dial(bedtime?.wakeAt);
  let off = dial(bedtime?.offAt);
  if (wake === null || off === null || wake === off) {
    wake = dial(DEFAULT_WAKE)!;
    off = dial(DEFAULT_BEDTIME)!;
  }
  let end = off;
  const wind = bedtime?.enabled ? dial(bedtime.windDownAt) : null;
  if (wind !== null && forward(wake, wind) > 0 && forward(wake, wind) < forward(wake, off)) end = wind;
  return {
    from: zonedToEpoch(date.year, date.month, date.day, wake, timeZone),
    to: zonedToEpoch(date.year, date.month, date.day, wake + forward(wake, end), timeZone),
  };
}

/**
 * Date (the sheet's header) and window of a printed agenda, `dayOffset` days from today.
 *
 * Normal sheet: one calendar date of the channel, in the channel's zone (no window). Kids sheet: waking up to bedtime
 * on the viewer's wall clock (`kidsWindow`), so its date is the viewer's date too. Counting it in the channel's zone
 * would print yesterday's programs for a family east of Brasília (Tokyo before noon, Lisbon before 03:00). The labels
 * stay on the channel's clock either way (buildAgenda).
 */
export function agendaSpan(
  now: number,
  dayOffset: number,
  channelZone: string,
  kids: { bedtime: Partial<BedtimeSettings> | null | undefined; timeZone: string } | null,
): { date: AgendaDate; window: AgendaWindow | null } {
  if (!kids) return { date: agendaDate(now, dayOffset, channelZone), window: null };
  const date = agendaDate(now, dayOffset, kids.timeZone);
  return { date, window: kidsWindow(date, kids.bedtime, kids.timeZone) };
}
