import { describe, expect, it } from 'vitest';
import { buildIcs, escapeText, foldLine, googleCalendarUrl, icsDate, icsFileName, icsUid, slugify, type CalendarEvent } from './ics';

const start = Date.UTC(2026, 11, 3, 17, 0, 0); // 14:00 in São Paulo
const event: CalendarEvent = {
  uid: icsUid('chiquinha-kids', start),
  start,
  end: start + 90 * 60_000,
  title: 'Cantigas, rimas & cia; ao vivo',
  description: 'Músicas para cantar junto.\nCom a Chiquinha!',
  location: 'ChiquinhaTV · Canal 101 (Chiquinha Kids)',
  url: `https://example.github.io/chiquinhatv/?canal=101&em=${start}`,
};

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

describe('ics helpers', () => {
  it('formats UTC basic dates', () => {
    expect(icsDate(start)).toBe('20261203T170000Z');
  });

  it('escapes TEXT values', () => {
    expect(escapeText('a, b; c\\d\ne')).toBe('a\\, b\\; c\\\\d\\ne');
    expect(escapeText('x\r\ny')).toBe('x\\ny');
  });

  it('folds long lines at 75 octets without splitting UTF-8 characters', () => {
    const line = `DESCRIPTION:${'ção 🎵 '.repeat(30)}`;
    const folded = foldLine(line);
    const parts = folded.split('\r\n');
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(utf8Bytes(part)).toBeLessThanOrEqual(75);
    expect(parts.slice(1).every((p) => p.startsWith(' '))).toBe(true);
    // Unfolding gives the original back.
    expect(parts.map((p, i) => (i ? p.slice(1) : p)).join('')).toBe(line);
    expect(foldLine('SHORT:ok')).toBe('SHORT:ok');
  });

  it('makes stable UIDs and safe file names', () => {
    expect(icsUid('chiquinha-kids', start)).toBe(`${start}-chiquinha-kids@chiquinhatv`);
    expect(icsUid('a b/c', 1)).toBe('1-abc@chiquinhatv');
    expect(slugify('Cantigas & Cia. — Ninar!')).toBe('cantigas-cia-ninar');
    expect(slugify('🎵🎵')).toBe('programa');
    expect(icsFileName('Ciência às 14h', start)).toBe('chiquinhatv-ciencia-as-14h-20261203T1700Z.ics');
  });
});

describe('buildIcs', () => {
  const ics = buildIcs(event, { now: start - 3_600_000, alarmMinutes: 5 });
  const lines = ics.split('\r\n');

  it('is a valid single-event calendar with CRLF line endings', () => {
    expect(lines[0]).toBe('BEGIN:VCALENDAR');
    expect(lines).toContain('VERSION:2.0');
    expect(lines).toContain('BEGIN:VEVENT');
    expect(lines).toContain('END:VEVENT');
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('writes the times in UTC and escapes the text', () => {
    expect(lines).toContain('DTSTART:20261203T170000Z');
    expect(lines).toContain('DTEND:20261203T183000Z');
    expect(lines).toContain('DTSTAMP:20261203T160000Z');
    expect(lines).toContain('SUMMARY:Cantigas\\, rimas & cia\\; ao vivo');
    expect(ics).toContain('DESCRIPTION:Músicas para cantar junto.\\nCom a Chiquinha!');
    expect(lines).toContain(`UID:${start}-chiquinha-kids@chiquinhatv`);
  });

  it('adds the alarm only when asked', () => {
    expect(lines).toContain('TRIGGER:-PT5M');
    expect(buildIcs(event, { now: start })).not.toContain('VALARM');
  });

  it('never lets an event end before it starts', () => {
    expect(buildIcs({ ...event, end: start - 1 }, { now: start })).toContain('DTEND:20261203T170100Z');
  });
});

describe('googleCalendarUrl', () => {
  it('builds a template link with UTC dates', () => {
    const url = new URL(googleCalendarUrl(event));
    expect(url.origin + url.pathname).toBe('https://calendar.google.com/calendar/render');
    expect(url.searchParams.get('action')).toBe('TEMPLATE');
    expect(url.searchParams.get('text')).toBe(event.title);
    expect(url.searchParams.get('dates')).toBe('20261203T170000Z/20261203T183000Z');
    expect(url.searchParams.get('details')).toBe(`${event.description}\n\n${event.url}`);
    expect(url.searchParams.get('location')).toBe(event.location);
  });
});
