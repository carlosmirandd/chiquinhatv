/**
 * Pure logic of the TV guide (EPG): day ranges, horizontal geometry, the virtualization window, airing
 * phases, keyboard neighbours, deep links and small validators for untrusted data.
 *
 * DOM-free on purpose: everything here is unit-tested in node (model.test.ts). The views only turn these
 * numbers into elements.
 */
import { airingsInRange, type Programs } from '../../core/schedule';
import { addDays, zonedParts, zonedToEpoch } from '../../core/time';
import { visibleChannels } from '../../data/grade';
import type { AppState } from '../../state/store';
import type { Airing, Category, Channel, Program } from '../../types';
import { DEFAULT_CHANNEL_ZONE } from './timeZoneLogic';

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

/** Day tabs: today + the next six days. */
export const GUIDE_DAYS = 7;
/** Kids mode keeps it simple: today and tomorrow. */
export const KIDS_GUIDE_DAYS = 2;
/** Step of the ← → time navigation. */
export const TIME_STEP = 2 * HOUR;
/** Time rendered on each side of the visible window (horizontal virtualization). */
export const RENDER_BUFFER = 3 * HOUR;
/** Re-render once the visible window gets closer than this to an edge of the rendered window. */
export const RENDER_MARGIN = HOUR;
/** Spacing of the time ruler ticks. */
export const RULER_STEP = 30 * MINUTE;

/** Zoom presets: pixels per hour. */
export const ZOOM_LEVELS = [200, 300, 400] as const;
export type Zoom = (typeof ZOOM_LEVELS)[number];
export const DEFAULT_ZOOM: Zoom = 300;

export function normalizeZoom(value: unknown): Zoom {
  return (ZOOM_LEVELS as readonly unknown[]).includes(value) ? (value as Zoom) : DEFAULT_ZOOM;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ---------------------------------------------------------------------------------------------------------------
// Days

export interface TimeWindow {
  /** Epoch ms (inclusive). */
  from: number;
  /** Epoch ms (exclusive). */
  to: number;
}

/** One local calendar day of the viewer (a guide tab). DST days are 23 or 25 hours long. */
export interface DayRange {
  /** 0 = today, 1 = tomorrow… */
  offset: number;
  start: number;
  end: number;
  year: number;
  month: number;
  day: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

export function dayRange(now: number, offset: number, timeZone: string): DayRange {
  const today = zonedParts(now, timeZone);
  const d = addDays(today.year, today.month, today.day, offset);
  const next = addDays(d.year, d.month, d.day, 1);
  return {
    offset,
    start: zonedToEpoch(d.year, d.month, d.day, 0, timeZone),
    end: zonedToEpoch(next.year, next.month, next.day, 0, timeZone),
    year: d.year,
    month: d.month,
    day: d.day,
    weekday: d.weekday,
  };
}

export function dayRanges(now: number, count: number, timeZone: string): DayRange[] {
  return Array.from({ length: Math.max(0, count) }, (_, i) => dayRange(now, i, timeZone));
}

/** Offset in days between the local day of `now` and the local day containing `t` (negative = past). */
export function dayOffsetOf(t: number, now: number, timeZone: string): number {
  const a = zonedParts(now, timeZone);
  const b = zonedParts(t, timeZone);
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY);
}

/** The same wall-clock moment on another day (keeps the time of day when switching day tabs). */
export function sameTimeOnDay(t: number, from: TimeWindow, to: TimeWindow): number {
  return clamp(to.from + (t - from.from), to.from, to.to - 1);
}

export function toWindow(day: DayRange): TimeWindow {
  return { from: day.start, to: day.end };
}

// ---------------------------------------------------------------------------------------------------------------
// Horizontal geometry

/** Pixels from the start of the day track. */
export function xAt(t: number, start: number, hourPx: number): number {
  return ((t - start) / HOUR) * hourPx;
}

export function timeAtX(x: number, start: number, hourPx: number): number {
  return start + (x / hourPx) * HOUR;
}

export function trackWidth(day: TimeWindow, hourPx: number): number {
  return Math.round(xAt(day.to, day.from, hourPx));
}

/** The time range currently on screen for a horizontal scroll position. */
export function visibleWindow(scrollLeft: number, viewportWidth: number, day: TimeWindow, hourPx: number): TimeWindow {
  const from = clamp(timeAtX(scrollLeft, day.from, hourPx), day.from, day.to);
  const to = clamp(timeAtX(scrollLeft + Math.max(0, viewportWidth), day.from, hourPx), from, day.to);
  return { from, to };
}

/** The range worth having in the DOM: the visible one plus a buffer on each side, inside the day. */
export function renderWindow(visible: TimeWindow, day: TimeWindow, buffer = RENDER_BUFFER): TimeWindow {
  return { from: Math.max(day.from, visible.from - buffer), to: Math.min(day.to, visible.to + buffer) };
}

/** True when the visible window got (almost) out of the rendered one. Day edges never trigger it. */
export function needsRerender(rendered: TimeWindow | null, visible: TimeWindow, day: TimeWindow, margin = RENDER_MARGIN): boolean {
  if (!rendered) return true;
  const leftOk = rendered.from <= day.from || visible.from - rendered.from >= margin;
  const rightOk = rendered.to >= day.to || rendered.to - visible.to >= margin;
  return !(leftOk && rightOk);
}

/** scrollLeft that puts `t` at `ratio` of the visible track (0 = left edge), clamped to the track. */
export function scrollLeftFor(t: number, day: TimeWindow, hourPx: number, viewportWidth: number, ratio = 0.25): number {
  const max = Math.max(0, trackWidth(day, hourPx) - viewportWidth);
  return clamp(Math.round(xAt(t, day.from, hourPx) - viewportWidth * ratio), 0, max);
}

export interface CellLayout {
  airing: Airing;
  key: string;
  /** Pixels from the start of the day track. */
  left: number;
  width: number;
  /** The airing started on the previous day (its cell is cut at midnight). */
  cutStart: boolean;
  /** The airing continues on the next day. */
  cutEnd: boolean;
}

/**
 * Cells of one channel row: the airings overlapping `window`, clipped to the day. Left and right edges are
 * rounded separately so neighbouring cells always touch, whatever the zoom.
 */
export function layoutCells(airings: readonly Airing[], day: TimeWindow, hourPx: number, window: TimeWindow = day): CellLayout[] {
  const out: CellLayout[] = [];
  for (const a of airings) {
    if (a.end <= window.from || a.start >= window.to) continue;
    if (a.end <= day.from || a.start >= day.to) continue;
    const left = Math.round(xAt(Math.max(a.start, day.from), day.from, hourPx));
    const right = Math.round(xAt(Math.min(a.end, day.to), day.from, hourPx));
    out.push({
      airing: a,
      key: airingKey(a.channelId, a.start),
      left,
      width: Math.max(1, right - left),
      cutStart: a.start < day.from,
      cutEnd: a.end > day.to,
    });
  }
  return out;
}

export interface RulerTick {
  t: number;
  x: number;
  /** On the hour (labels are bolder). */
  major: boolean;
}

export function rulerTicks(day: TimeWindow, hourPx: number, step = RULER_STEP): RulerTick[] {
  const out: RulerTick[] = [];
  for (let t = day.from; t < day.to; t += step) {
    out.push({ t, x: Math.round(xAt(t, day.from, hourPx)), major: (t - day.from) % HOUR === 0 });
  }
  return out;
}

/** Position of the "now" line, or null when now is not inside the day shown. */
export function nowX(now: number, day: TimeWindow, hourPx: number): number | null {
  return now >= day.from && now < day.to ? xAt(now, day.from, hourPx) : null;
}

/** Where a ruler label's text starts, after its tick line (CSS padding-left of .guide-grid__tick). */
export const RULER_LABEL_INSET = 7;
/** Space kept clear between the "now" pill and a ruler label. */
export const PILL_GAP = 4;

/**
 * Indexes of the ruler ticks whose label the "now" pill (centered on `pillX`) covers, even partly: their text is
 * hidden meanwhile, so no half-covered "07:3" shows around the pill. A label's text runs from `x + inset` to
 * `x + labelWidth`. Works at any zoom: everything is in pixels of the track.
 */
export function ticksUnderPill(
  ticks: readonly Pick<RulerTick, 'x'>[],
  pillX: number,
  pillWidth: number,
  labelWidth: number,
  inset = RULER_LABEL_INSET,
  gap = PILL_GAP,
): number[] {
  const left = pillX - pillWidth / 2 - gap;
  const right = pillX + pillWidth / 2 + gap;
  const out: number[] = [];
  ticks.forEach((tick, i) => {
    if (tick.x + inset < right && tick.x + labelWidth > left) out.push(i);
  });
  return out;
}

/** How much a cell can show at a given width. */
export type Density = 'min' | 'xs' | 'sm' | 'md' | 'lg';

export function cellDensity(width: number): Density {
  if (width < 30) return 'min'; // color only (the label is in aria-label / title)
  if (width < 80) return 'xs'; // title
  if (width < 150) return 'sm'; // title + time
  if (width < 260) return 'md'; // roomier text
  return 'lg'; // + episode thumbnail chip
}

// ---------------------------------------------------------------------------------------------------------------
// Airings

export type Phase = 'past' | 'live' | 'upcoming';

export function phaseOf(a: { start: number; end: number }, now: number): Phase {
  if (now < a.start) return 'upcoming';
  return now >= a.end ? 'past' : 'live';
}

export function progressOf(a: { start: number; end: number }, now: number): number {
  return a.end > a.start ? clamp((now - a.start) / (a.end - a.start), 0, 1) : 0;
}

/** Key of one airing (also the reminder key): `${channelId}|${start}`. */
export function airingKey(channelId: string, start: number): string {
  return `${channelId}|${start}`;
}

export function parseAiringKey(key: string): { channelId: string; start: number } | null {
  const i = key.lastIndexOf('|');
  if (i <= 0) return null;
  const raw = key.slice(i + 1);
  if (!/^-?\d+$/.test(raw)) return null;
  return { channelId: key.slice(0, i), start: Number(raw) };
}

/** The airing that contains `t`; otherwise the closest one. */
export function airingNear(list: readonly Airing[], t: number): Airing | undefined {
  let best: Airing | undefined;
  let bestDistance = Infinity;
  for (const a of list) {
    if (a.start <= t && t < a.end) return a;
    const distance = t < a.start ? a.start - t : t - a.end + 1;
    if (distance < bestDistance) {
      best = a;
      bestDistance = distance;
    }
  }
  return best;
}

/** Previous/next airing of a row (for ← →). */
export function neighbourAiring(list: readonly Airing[], start: number, dir: -1 | 1): Airing | undefined {
  const i = list.findIndex((a) => a.start === start);
  return i < 0 ? undefined : list[i + dir];
}

/** The next instant after `now` at which any airing of `lists` starts or ends (the views re-render then). */
export function nextBoundary(lists: Iterable<readonly Airing[]>, now: number): number {
  let next = Infinity;
  for (const list of lists) {
    for (const a of list) {
      if (a.start > now && a.start < next) next = a.start;
      if (a.end > now && a.end < next) next = a.end;
    }
  }
  return next;
}

/** The airing of a channel containing instant `t`. */
export function airingAtTime(channel: Channel, programs: Programs, t: number): Airing | undefined {
  return airingsInRange(channel, programs, t, t + 1).find((a) => a.start <= t && t < a.end);
}

/**
 * "Próximas exibições": the next airings of the same program on that channel, within `horizon` from now and
 * after the airing being shown (an airing on air now counts when the one shown is already over).
 */
export function nextAirings(channel: Channel, programs: Programs, airing: Airing, now: number, count = 5, horizon = 7 * DAY): Airing[] {
  const from = Math.max(now, airing.end);
  if (from >= now + horizon) return [];
  return airingsInRange(channel, programs, from, now + horizon)
    .filter((a) => a.programId === airing.programId && a.start !== airing.start)
    .slice(0, count);
}

// ---------------------------------------------------------------------------------------------------------------
// Channels and filters

/** Channels shown by the guide. Kids mode hides the filters, so they must not hide channels either. */
export function guideChannels(channels: Channel[], s: AppState): Channel[] {
  return visibleChannels(channels, s.kids ? { ...s, category: 'all', langFilter: 'all', calmOnly: false } : s);
}

export function hasActiveFilters(s: Pick<AppState, 'category' | 'langFilter' | 'calmOnly'>): boolean {
  return s.category !== 'all' || s.langFilter !== 'all' || s.calmOnly;
}

/** Category chips worth showing: the ones that have at least one channel (plus the selected one). */
export function categoryOptions(categories: readonly Category[], channels: readonly Channel[], selected?: string): Category[] {
  const used = new Set<string>(channels.map((c) => c.category));
  return categories.filter((c) => used.has(c.id) || c.id === selected);
}

/** Channel referenced by a URL parameter: a number (`101`) or an id (`chiquinha-kids`). */
export function findChannel(channels: readonly Channel[], ref: string): Channel | undefined {
  const value = ref.trim();
  if (/^\d+$/.test(value)) return channels.find((c) => c.number === Number(value));
  return channels.find((c) => c.id === value);
}

export type GuideView = 'grid' | 'list';

/** 'auto' = list on narrow screens. Kids mode always uses the big friendly cards. */
export function resolveView(pref: 'auto' | GuideView, narrow: boolean, kids: boolean): GuideView {
  if (kids) return 'list';
  if (pref === 'auto') return narrow ? 'list' : 'grid';
  return pref;
}

/** What the guide (cards and program sheet) may offer besides watching. */
export interface GuideOffers {
  /** "Assistir no YouTube" on the cards, "Ver no YouTube" on each episode of the line-up. */
  youtubeLinks: boolean;
  /** The creator's name links to their channel. */
  creatorLink: boolean;
  /** "Adicionar ao calendário": .ics download and the Google Agenda link. */
  calendar: boolean;
  /** "Compartilhar" (system share sheet or clipboard). */
  share: boolean;
  /** "Lembrar-me", the bells and the system notification opt-in. */
  reminders: boolean;
  /** "Imprimir programação do dia". */
  print: boolean;
  /** "Editar canal" (opens the builder). */
  editChannel: boolean;
}

/**
 * Kids mode: no outbound links and no sharing. Attribution stays, as text only (video title, "Vídeo do YouTube",
 * creator), like everywhere else in kids mode; the full YouTube is one adult step away (the now panel's parental
 * gate). No calendar, share, reminders, notification prompts, print or builder either.
 */
export function guideOffers(kids: boolean): GuideOffers {
  const on = !kids;
  return { youtubeLinks: on, creatorLink: on, calendar: on, share: on, reminders: on, print: on, editChannel: on };
}

// ---------------------------------------------------------------------------------------------------------------
// Deep links and sharing

/** ISO date or date-time without an offset: `2026-12-05`, `2026-12-05T10:00`, `2026-12-05 10:00:30.5`. */
const LOCAL_ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/i;
/** ISO date-time with an explicit offset (`Z`, `+09:00`, `-0300`): Date.parse reads it the same everywhere. */
const OFFSET_ISO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * `?em=` value: epoch ms (13 digits), epoch seconds (10 digits) or an ISO date. An ISO value without an offset is a
 * wall-clock time of `timeZone` (the schedule's zone), so the same hand-written link opens the same airing for every
 * viewer; a date alone means 00:00 of that date.
 */
export function parseInstant(value: string | null | undefined, timeZone: string = DEFAULT_CHANNEL_ZONE): number | null {
  const v = value?.trim();
  if (!v) return null;
  if (/^\d{9,11}$/.test(v)) return Number(v) * 1000;
  if (/^\d{12,14}$/.test(v)) return Number(v);
  if (OFFSET_ISO.test(v)) {
    // The standard form Date.parse must read everywhere: "T" separator, "±hh:mm" offset.
    const ms = Date.parse(v.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    return Number.isFinite(ms) ? ms : null;
  }
  const m = LOCAL_ISO.exec(v);
  if (!m) return null;
  const part = (i: number): number => Number(m[i] ?? 0);
  const [year, month, day, hour, minute, second] = [part(1), part(2), part(3), part(4), part(5), part(6)];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  // Reject impossible dates (2026-02-31) instead of rolling them over.
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  try {
    return zonedToEpoch(year, month, day, hour * 60 + minute, timeZone) + second * 1000;
  } catch {
    return null;
  }
}

export interface DeepLink {
  at: number;
  /** `?canal=` (number or id), when present. */
  channel: string | null;
}

/** `?em=` and `?canal=`. ISO values without an offset are read in `timeZone` (the guide's channel zone). */
export function parseDeepLink(search: string, timeZone: string = DEFAULT_CHANNEL_ZONE): DeepLink | null {
  const q = new URLSearchParams(search);
  const at = parseInstant(q.get('em'), timeZone);
  if (at === null) return null;
  const channel = (q.get('canal') ?? q.get('channel'))?.trim() || null;
  return { at, channel };
}

/** Link that opens the details of an airing: same page, only `?canal=<n>&em=<start ms>`. */
export function shareUrl(href: string, channelNumber: number, start: number): string {
  const url = new URL(href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('canal', String(channelNumber));
  url.searchParams.set('em', String(start));
  return url.href;
}

/** The current URL without `?em=` (so a reload does not reopen the sheet). */
export function withoutInstant(href: string): string {
  const url = new URL(href);
  url.searchParams.delete('em');
  return url.href;
}

// ---------------------------------------------------------------------------------------------------------------
// Untrusted data (grade, user channels, share links)

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function safeColor(color: string | undefined | null): string | null {
  const c = color?.trim();
  return c && HEX_COLOR.test(c) ? c : null;
}

/** Background of a program cell: the program's pastel, else the category accent (tinted lightly by CSS). */
export function cellColor(program: Program | undefined, category: Category | undefined): { color: string | null; tinted: boolean } {
  const own = safeColor(program?.color);
  if (own) return { color: own, tinted: false };
  return { color: safeColor(category?.color), tinted: true };
}

export function safeHttpUrl(value: string | undefined | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

export function isVideoId(id: string | undefined | null): id is string {
  return !!id && /^[A-Za-z0-9_-]{11}$/.test(id);
}

/** Official 16:9 thumbnail (shown at its own ratio, never cropped or filtered). */
export function thumbUrl(videoId: string): string | null {
  return isVideoId(videoId) ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg` : null;
}

/** "Assistir no YouTube", optionally at a given second. */
export function watchUrl(videoId: string, seconds?: number): string | null {
  if (!isVideoId(videoId)) return null;
  const t = seconds && seconds >= 1 ? `&t=${Math.floor(seconds)}s` : '';
  return `https://www.youtube.com/watch?v=${videoId}${t}`;
}
