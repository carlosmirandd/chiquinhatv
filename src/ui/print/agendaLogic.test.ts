import { describe, expect, it } from 'vitest';
import { airingsForDate } from '../../core/schedule';
import { zonedToEpoch } from '../../core/time';
import { DEFAULT_STATE } from '../../state/store';
import type { Channel, Program } from '../../types';
import {
  DESCRIPTION_MAX,
  agendaDate,
  agendaSpan,
  buildAgenda,
  dayOffsetOfKey,
  displayUrl,
  kidsWindow,
  shortText,
  wallClock,
} from './agendaLogic';

const TZ = 'America/Sao_Paulo';
const HOUR = 3_600_000;
/** 2026-12-03 (Thursday) at hh:mm in São Paulo. */
const at = (h: number, m = 0, day = 3) => zonedToEpoch(2026, 12, day, h * 60 + m, TZ);
const NOW = at(10);

const LONG =
  'Músicas, histórias e brincadeiras para começar o dia com calma: cantigas de roda, contos curtos e desenhos ' +
  'tranquilos escolhidos a dedo para crianças pequenas e suas famílias.';

function program(id: string, extra: Partial<Program> = {}): Program {
  return {
    id,
    title: { pt: `Programa ${id}`, en: `Show ${id}` },
    episodes: [{ id: `${id}`.padEnd(11, 'x').slice(0, 11), title: id, duration: 900 }],
    ...extra,
  };
}

const programs: Record<string, Program> = {
  morning: program('morning', {
    title: { pt: 'Manhã', en: 'Morning' },
    description: { pt: LONG, en: 'Songs and stories.' },
    creator: '  Canal Manhã ',
  }),
  cartoons: program('cartoons', { title: 'Desenhos' }),
  night: program('night', { title: { pt: 'Noite', en: 'Night' }, description: { pt: 'Cantigas de ninar.', en: 'Lullabies.' } }),
  live: program('live', { title: { pt: 'Rádio 24h', en: '24/7 Radio' }, episodes: [{ id: 'jfKfPfyJRdk', title: 'Live', duration: 0, live: true }] }),
};

function channel(extra: Partial<Channel> = {}): Channel {
  return {
    id: 'kids',
    number: 101,
    name: { pt: 'Chiquinha Kids', en: 'Chiquinha Kids EN' },
    lang: 'pt',
    category: 'kids',
    timezone: TZ,
    fallback: 'night',
    schedule: [
      { days: 'daily', start: '06:00', end: '09:00', program: 'morning' },
      { days: 'daily', start: '09:00', end: '12:00', program: 'cartoons' },
      { days: 'daily', start: '20:00', end: '24:00', program: 'night' },
    ],
    ...extra,
  };
}

const labels = (rows: { startLabel: string; endLabel: string; title: string }[]) => rows.map((r) => [r.startLabel, r.endLabel, r.title]);

describe('buildAgenda', () => {
  it('lists every airing of the day in the channel zone, from the scheduler', () => {
    const ch = channel();
    const agenda = buildAgenda({ channel: ch, programs, now: NOW, lang: 'pt' });
    expect(agenda).toMatchObject({ channelId: 'kids', number: 101, name: 'Chiquinha Kids', timeZone: TZ });
    expect(agenda.date).toEqual({ year: 2026, month: 12, day: 3, weekday: 4 });
    expect(labels(agenda.rows)).toEqual([
      ['00:00', '06:00', 'Noite'],
      ['06:00', '09:00', 'Manhã'],
      ['09:00', '12:00', 'Desenhos'],
      ['12:00', '00:00', 'Noite'],
    ]);
    // Exactly the guide's data: same airings, same instants.
    const airings = airingsForDate(ch, programs, 2026, 12, 3);
    expect(agenda.rows.map((r) => [r.programId, r.start, r.end])).toEqual(airings.map((a) => [a.programId, a.start, a.end]));
  });

  it('carries the creator and a short description', () => {
    const rows = buildAgenda({ channel: channel(), programs, now: NOW, lang: 'pt' }).rows;
    const morning = rows.find((r) => r.programId === 'morning')!;
    expect(morning.creator).toBe('Canal Manhã');
    expect(morning.description.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    expect(morning.description.endsWith('…')).toBe(true);
    const cartoons = rows.find((r) => r.programId === 'cartoons')!;
    expect(cartoons).toMatchObject({ creator: '', description: '', allDay: false });
  });

  it('speaks the interface language', () => {
    const agenda = buildAgenda({ channel: channel(), programs, now: NOW, lang: 'en' });
    expect(agenda.name).toBe('Chiquinha Kids EN');
    expect(agenda.rows.map((r) => r.title)).toEqual(['Night', 'Morning', 'Desenhos', 'Night']);
    expect(agenda.rows[1]!.description).toBe('Songs and stories.');
  });

  it('counts days from today in the channel zone', () => {
    expect(buildAgenda({ channel: channel(), programs, now: NOW, dayOffset: 1, lang: 'pt' }).date).toEqual({
      year: 2026,
      month: 12,
      day: 4,
      weekday: 5,
    });
    expect(buildAgenda({ channel: channel(), programs, now: NOW, dayOffset: -1, lang: 'pt' }).date.day).toBe(2);
    // 01:30 UTC on Dec 4 is still Dec 3 (22:30) in São Paulo.
    expect(buildAgenda({ channel: channel(), programs, now: Date.UTC(2026, 11, 4, 1, 30), lang: 'pt' }).date.day).toBe(3);
  });

  it('marks a round-the-clock block as all day (DST days included)', () => {
    const live = channel({ fallback: 'live', schedule: [{ days: 'daily', start: '00:00', end: '24:00', program: 'live' }] });
    const rows = buildAgenda({ channel: live, programs, now: NOW, lang: 'pt' }).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ allDay: true, startLabel: '00:00', endLabel: '00:00', title: 'Rádio 24h' });

    const ny = { ...live, timezone: 'America/New_York' };
    const dst = buildAgenda({ channel: ny, programs, now: Date.UTC(2026, 2, 8, 15), lang: 'en' }).rows;
    expect(dst).toHaveLength(1);
    expect(dst[0]!.allDay).toBe(true);
    expect(dst[0]!.end - dst[0]!.start).toBe(23 * HOUR);
  });

  it('keeps only the window, clipped to it (kids variant)', () => {
    const span = kidsWindow({ year: 2026, month: 12, day: 3 }, DEFAULT_STATE.bedtime, TZ);
    const agenda = buildAgenda({ channel: channel(), programs, now: NOW, lang: 'pt', window: span });
    expect(labels(agenda.rows)).toEqual([
      ['07:00', '09:00', 'Manhã'],
      ['09:00', '12:00', 'Desenhos'],
      ['12:00', '20:30', 'Noite'],
    ]);
    expect(agenda.rows.every((r) => !r.allDay)).toBe(true);
  });

  it('joins the same program across midnight into one block', () => {
    const agenda = buildAgenda({ channel: channel(), programs, now: NOW, lang: 'pt', window: { from: at(19), to: at(2, 0, 4) } });
    expect(labels(agenda.rows)).toEqual([['19:00', '02:00', 'Noite']]);
    expect(agenda.rows[0]!.end).toBe(at(2, 0, 4));
  });

  it('returns no rows when nothing airs in the window', () => {
    expect(buildAgenda({ channel: channel(), programs, now: NOW, lang: 'pt', window: { from: at(8), to: at(8) } }).rows).toEqual([]);
  });
});

describe('kidsWindow', () => {
  const date = { year: 2026, month: 12, day: 3 };

  it('goes from waking up to bedtime', () => {
    expect(kidsWindow(date, { enabled: false, wakeAt: '07:00', offAt: '20:30', windDownAt: '19:30' }, TZ)).toEqual({ from: at(7), to: at(20, 30) });
  });

  it('ends at the wind-down when bedtime is on (the lullaby channel takes over)', () => {
    expect(kidsWindow(date, { enabled: true, wakeAt: '07:00', offAt: '20:30', windDownAt: '19:30' }, TZ)).toEqual({ from: at(7), to: at(19, 30) });
    // No wind-down period (same time as off), or a wind-down outside the day: bedtime itself.
    expect(kidsWindow(date, { enabled: true, wakeAt: '07:00', offAt: '20:30', windDownAt: '20:30' }, TZ).to).toBe(at(20, 30));
    expect(kidsWindow(date, { enabled: true, wakeAt: '07:00', offAt: '20:30', windDownAt: '06:00' }, TZ).to).toBe(at(20, 30));
  });

  it('allows a bedtime after midnight', () => {
    expect(kidsWindow(date, { enabled: false, wakeAt: '07:00', offAt: '00:30' }, TZ)).toEqual({ from: at(7), to: at(0, 30, 4) });
  });

  it('falls back to 07:00–20:30 for missing or malformed settings', () => {
    const fallback = { from: at(7), to: at(20, 30) };
    expect(kidsWindow(date, null, TZ)).toEqual(fallback);
    expect(kidsWindow(date, { wakeAt: 'cedo', offAt: '20:30' }, TZ)).toEqual(fallback);
    expect(kidsWindow(date, { wakeAt: '08:00', offAt: '08:00' }, TZ)).toEqual(fallback);
  });

  it("uses the viewer's zone for the bedtime times (labels stay in the channel zone)", () => {
    const span = kidsWindow(date, { enabled: false, wakeAt: '07:00', offAt: '20:30' }, 'America/Manaus');
    expect(span.from).toBe(at(8));
    const agenda = buildAgenda({ channel: channel(), programs, now: NOW, lang: 'pt', window: span });
    expect(agenda.rows[0]!.startLabel).toBe('08:00');
    expect(agenda.rows[agenda.rows.length - 1]!.endLabel).toBe('21:30');
  });
});

describe('agendaSpan', () => {
  const bedtime = { enabled: false, wakeAt: '07:00', offAt: '20:30' };

  it("normal sheet: one calendar date of the channel, no window", () => {
    expect(agendaSpan(NOW, 1, TZ, null)).toEqual({ date: { year: 2026, month: 12, day: 4, weekday: 5 }, window: null });
  });

  it("kids sheet: the viewer's today, from waking up to bedtime (a family east of Brasília)", () => {
    // Tokyo, 2026-12-04 08:00 local = 2026-12-03 20:00 in São Paulo: the household date is already Dec 4.
    const tokyo = 'Asia/Tokyo';
    const now = zonedToEpoch(2026, 12, 4, 8 * 60, tokyo);
    const { date, window } = agendaSpan(now, 0, TZ, { bedtime, timeZone: tokyo });
    expect(date).toEqual({ year: 2026, month: 12, day: 4, weekday: 5 });
    expect(window).toEqual({ from: zonedToEpoch(2026, 12, 4, 7 * 60, tokyo), to: zonedToEpoch(2026, 12, 4, 20 * 60 + 30, tokyo) });
    // Today's window, not yesterday's: it has not ended yet.
    expect(window!.to).toBeGreaterThan(now);
    // Labels stay on the channel's clock (as designed): Tokyo 07:00 = 19:00 in São Paulo.
    const agenda = buildAgenda({ channel: channel(), programs, now, lang: 'pt', window });
    expect(agenda.rows[0]!.startLabel).toBe('19:00');
  });

  it('kids sheet in Lisbon before 03:00 (Brasília still on the day before)', () => {
    const lisbon = 'Europe/Lisbon';
    const now = zonedToEpoch(2026, 12, 4, 60, lisbon);
    expect(agendaSpan(now, 0, TZ, { bedtime, timeZone: lisbon }).date.day).toBe(4);
    expect(agendaSpan(now, 0, TZ, null).date.day).toBe(3);
  });

  it('kids sheet in Brasília is unchanged', () => {
    const { date, window } = agendaSpan(NOW, 0, TZ, { bedtime, timeZone: TZ });
    expect(date.day).toBe(3);
    expect(window).toEqual({ from: at(7), to: at(20, 30) });
  });
});

describe('helpers', () => {
  it('agendaDate / dayOffsetOfKey count calendar days in a zone', () => {
    expect(agendaDate(NOW, 2, TZ)).toEqual({ year: 2026, month: 12, day: 5, weekday: 6 });
    expect(agendaDate(NOW, 29, TZ)).toMatchObject({ year: 2027, month: 1, day: 1 });
    expect(dayOffsetOfKey('2026-12-03', NOW, TZ)).toBe(0);
    expect(dayOffsetOfKey('2026-12-04', NOW, TZ)).toBe(1);
    expect(dayOffsetOfKey('2026-12-01', NOW, TZ)).toBe(-2);
    expect(dayOffsetOfKey('ontem', NOW, TZ)).toBe(0);
  });

  it('wallClock writes HH:MM on the zone wall clock', () => {
    expect(wallClock(at(7, 5), TZ)).toBe('07:05');
    expect(wallClock(at(7, 5), 'UTC')).toBe('10:05');
    expect(wallClock(at(0, 0, 4), TZ)).toBe('00:00');
  });

  it('shortText collapses spaces and cuts at a word with an ellipsis', () => {
    expect(shortText('  Curto   e  simples ')).toBe('Curto e simples');
    expect(shortText('')).toBe('');
    const cut = shortText(LONG, 60);
    expect(cut.length).toBeLessThanOrEqual(60);
    expect(cut.endsWith('…')).toBe(true);
    expect(LONG.startsWith(cut.slice(0, -1))).toBe(true);
    expect(cut).not.toMatch(/[\s,:]…$/);
  });

  it('displayUrl prints the site without protocol or trailing slash', () => {
    expect(displayUrl('https://user.github.io/chiquinhatv/')).toBe('user.github.io/chiquinhatv');
    expect(displayUrl('http://localhost:5193/')).toBe('localhost:5193');
    expect(displayUrl('https://chiquinha.tv/?canal=101#x')).toBe('chiquinha.tv');
  });
});
