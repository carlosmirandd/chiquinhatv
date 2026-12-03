/**
 * "Adicionar ao calendário", built entirely in the browser (no server, no third-party script):
 * an RFC 5545 .ics file and a Google Calendar template link. Pure functions, tested in ics.test.ts.
 */

export interface CalendarEvent {
  /** Globally unique and stable for the same airing (re-importing updates instead of duplicating). */
  uid: string;
  start: number;
  end: number;
  title: string;
  description?: string;
  location?: string;
  url?: string;
}

export interface IcsOptions {
  /** DTSTAMP (epoch ms). */
  now: number;
  /** Adds a display alarm this many minutes before the start (0/undefined = none). */
  alarmMinutes?: number;
  /** Text of the alarm (defaults to the title). */
  alarmText?: string;
}

const CRLF = '\r\n';
const MAX_OCTETS = 75;

/** 2026-12-03T17:00:00.000Z → 20261203T170000Z */
export function icsDate(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
}

/** TEXT value escaping (RFC 5545 §3.3.11). */
export function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

function utf8Length(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

/**
 * Folds a content line at 75 octets (RFC 5545 §3.1): CRLF + one space, never splitting a UTF-8 character
 * (accents and emoji are common in program titles).
 */
export function foldLine(line: string): string {
  const parts: string[] = [];
  let current = '';
  let octets = 0;
  let limit = MAX_OCTETS;
  for (const ch of line) {
    const size = utf8Length(ch.codePointAt(0) ?? 0);
    if (octets + size > limit) {
      parts.push(current);
      current = '';
      octets = 0;
      limit = MAX_OCTETS - 1; // continuation lines start with a space
    }
    current += ch;
    octets += size;
  }
  parts.push(current);
  return parts.join(`${CRLF} `);
}

/** Single-line value without control characters (for URI and UID properties). */
function plain(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
}

export function buildIcs(event: CalendarEvent, opts: IcsOptions): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ChiquinhaTV//Guia de programacao//PT',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${plain(event.uid)}`,
    `DTSTAMP:${icsDate(opts.now)}`,
    `DTSTART:${icsDate(event.start)}`,
    `DTEND:${icsDate(Math.max(event.end, event.start + 60_000))}`,
    `SUMMARY:${escapeText(event.title)}`,
  ];
  if (event.description) lines.push(`DESCRIPTION:${escapeText(event.description)}`);
  if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
  if (event.url) lines.push(`URL:${plain(event.url)}`);
  lines.push('TRANSP:TRANSPARENT');
  if (opts.alarmMinutes && opts.alarmMinutes > 0) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeText(opts.alarmText ?? event.title)}`,
      `TRIGGER:-PT${Math.round(opts.alarmMinutes)}M`,
      'END:VALARM',
    );
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.map(foldLine).join(CRLF) + CRLF;
}

/** Stable UID for one airing of one channel. */
export function icsUid(channelId: string, start: number): string {
  return `${start}-${channelId.replace(/[^A-Za-z0-9-]/g, '')}@chiquinhatv`;
}

/** Readable ASCII slug for file names: "Cantigas & Cia." → "cantigas-cia". */
export function slugify(value: string, max = 40): string {
  const slug = value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
  return slug || 'programa';
}

/** chiquinhatv-cantigas-20261203T1700Z.ics (UTC, like the file content). */
export function icsFileName(title: string, start: number): string {
  return `chiquinhatv-${slugify(title)}-${icsDate(start).slice(0, 13)}Z.ics`;
}

/** Google Calendar "create event" template (opened only when the viewer clicks it). */
export function googleCalendarUrl(event: CalendarEvent): string {
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates: `${icsDate(event.start)}/${icsDate(Math.max(event.end, event.start + 60_000))}`,
  });
  const details = [event.description, event.url].filter(Boolean).join('\n\n');
  if (details) params.set('details', details);
  if (event.location) params.set('location', event.location);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
