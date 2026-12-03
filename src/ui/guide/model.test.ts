import { describe, expect, it } from 'vitest';
import { airingsInRange } from '../../core/schedule';
import { zonedToEpoch } from '../../core/time';
import { DEFAULT_STATE, type AppState } from '../../state/store';
import type { Airing, Category, Channel, Program } from '../../types';
import {
  DEFAULT_ZOOM,
  HOUR,
  MINUTE,
  ZOOM_LEVELS,
  airingAtTime,
  airingKey,
  airingNear,
  categoryOptions,
  cellColor,
  cellDensity,
  dayOffsetOf,
  dayRange,
  dayRanges,
  findChannel,
  guideChannels,
  guideOffers,
  hasActiveFilters,
  isVideoId,
  layoutCells,
  needsRerender,
  neighbourAiring,
  nextAirings,
  nextBoundary,
  normalizeZoom,
  nowX,
  parseAiringKey,
  parseDeepLink,
  parseInstant,
  phaseOf,
  progressOf,
  renderWindow,
  resolveView,
  rulerTicks,
  safeColor,
  safeHttpUrl,
  sameTimeOnDay,
  scrollLeftFor,
  shareUrl,
  thumbUrl,
  ticksUnderPill,
  timeAtX,
  toWindow,
  trackWidth,
  visibleWindow,
  watchUrl,
  withoutInstant,
  xAt,
} from './model';

const TZ = 'America/Sao_Paulo';
/** 2026-12-03 (Thursday) at hh:mm in São Paulo. */
const at = (h: number, m = 0, day = 3) => zonedToEpoch(2026, 12, day, h * 60 + m, TZ);

function program(id: string, durations: number[], color?: string): Program {
  return {
    id,
    title: { pt: `Programa ${id}`, en: `Show ${id}` },
    color,
    episodes: durations.map((d, i) => ({ id: `${id}${i}`.padEnd(11, 'x').slice(0, 11), title: `${id} ${i}`, duration: d })),
  };
}

const programs: Record<string, Program> = {
  morning: program('morning', [600, 900], '#ffe4e4'),
  cartoons: program('cartoons', [1200]),
  night: program('night', [1800]),
};

function channel(id: string, number: number, extra: Partial<Channel> = {}): Channel {
  return {
    id,
    number,
    name: { pt: id, en: id },
    lang: 'pt',
    category: 'kids',
    timezone: TZ,
    fallback: 'night',
    schedule: [
      { days: 'daily', start: '06:00', end: '12:00', program: 'morning' },
      { days: 'daily', start: '14:00', end: '16:00', program: 'cartoons' },
    ],
    ...extra,
  };
}

const kids = channel('chiquinha-kids', 101);
const tech = channel('tech-talks', 201, { category: 'tech', lang: 'en' });
const calm = channel('lofi', 401, { category: 'music', lang: 'multi', tags: ['calm'] });

function state(patch: Partial<AppState> = {}): AppState {
  return { ...DEFAULT_STATE, ...patch };
}

describe('zoom', () => {
  it('accepts only the presets', () => {
    expect(normalizeZoom(200)).toBe(200);
    expect(normalizeZoom(400)).toBe(400);
    expect(normalizeZoom(250)).toBe(DEFAULT_ZOOM);
    expect(normalizeZoom('300')).toBe(DEFAULT_ZOOM);
    expect(normalizeZoom(null)).toBe(DEFAULT_ZOOM);
  });
});

describe('days', () => {
  it('builds local day ranges (24 h, midnight to midnight)', () => {
    const day = dayRange(at(15), 0, TZ);
    expect(day.start).toBe(at(0));
    expect(day.end).toBe(at(0, 0, 4));
    expect(day.end - day.start).toBe(24 * HOUR);
    expect([day.year, day.month, day.day, day.weekday]).toEqual([2026, 12, 3, 4]);
  });

  it('crosses months and keeps offsets', () => {
    const days = dayRanges(zonedToEpoch(2026, 11, 30, 23 * 60 + 59, TZ), 3, TZ);
    expect(days.map((d) => [d.offset, d.month, d.day])).toEqual([
      [0, 11, 30],
      [1, 12, 1],
      [2, 12, 2],
    ]);
  });

  it('handles DST days (23 h in New York on 2026-03-08)', () => {
    const ny = 'America/New_York';
    const now = zonedToEpoch(2026, 3, 8, 12 * 60, ny);
    const day = dayRange(now, 0, ny);
    expect(day.end - day.start).toBe(23 * HOUR);
    expect(rulerTicks(toWindow(day), 300)).toHaveLength(46);
  });

  it('computes the day offset of an instant', () => {
    expect(dayOffsetOf(at(23, 59), at(0, 1), TZ)).toBe(0);
    expect(dayOffsetOf(at(0, 30, 5), at(22), TZ)).toBe(2);
    expect(dayOffsetOf(at(10, 0, 2), at(9), TZ)).toBe(-1);
  });

  it('maps the same time of day to another day', () => {
    const today = toWindow(dayRange(at(10), 0, TZ));
    const tomorrow = toWindow(dayRange(at(10), 1, TZ));
    expect(sameTimeOnDay(at(14, 30), today, tomorrow)).toBe(at(14, 30, 4));
    // Clamped inside the target day.
    expect(sameTimeOnDay(today.to + HOUR, today, tomorrow)).toBe(tomorrow.to - 1);
  });
});

describe('geometry', () => {
  const day = toWindow(dayRange(at(10), 0, TZ));

  it('converts between time and pixels', () => {
    expect(xAt(day.from + 90 * MINUTE, day.from, 200)).toBe(300);
    expect(timeAtX(300, day.from, 200)).toBe(day.from + 90 * MINUTE);
    expect(trackWidth(day, 300)).toBe(7200);
  });

  it('computes visible and rendered windows, clamped to the day', () => {
    const visible = visibleWindow(600, 900, day, 300); // 2 h → 5 h
    expect(visible).toEqual({ from: day.from + 2 * HOUR, to: day.from + 5 * HOUR });
    expect(renderWindow(visible, day)).toEqual({ from: day.from, to: day.from + 8 * HOUR });
    const end = visibleWindow(7000, 900, day, 300);
    expect(end.to).toBe(day.to);
  });

  it('re-renders only near the edges of the rendered window', () => {
    const rendered = { from: day.from + 4 * HOUR, to: day.from + 12 * HOUR };
    expect(needsRerender(null, rendered, day)).toBe(true);
    expect(needsRerender(rendered, { from: day.from + 6 * HOUR, to: day.from + 9 * HOUR }, day)).toBe(false);
    expect(needsRerender(rendered, { from: day.from + 4.5 * HOUR, to: day.from + 7 * HOUR }, day)).toBe(true);
    expect(needsRerender(rendered, { from: day.from + 9 * HOUR, to: day.from + 11.5 * HOUR }, day)).toBe(true);
    // At the start of the day there is nothing more to render on the left.
    expect(needsRerender({ from: day.from, to: day.from + 6 * HOUR }, { from: day.from, to: day.from + 2 * HOUR }, day)).toBe(false);
  });

  it('places a time at a ratio of the viewport, clamped to the track', () => {
    expect(scrollLeftFor(day.from + 10 * HOUR, day, 300, 1200, 0.25)).toBe(3000 - 300);
    expect(scrollLeftFor(day.from, day, 300, 1200)).toBe(0);
    expect(scrollLeftFor(day.to, day, 300, 1200, 0.25)).toBe(7200 - 1200);
  });

  it('positions the now line only inside the day', () => {
    expect(nowX(day.from + HOUR, day, 300)).toBe(300);
    expect(nowX(day.to, day, 300)).toBeNull();
    expect(nowX(day.from - 1, day, 300)).toBeNull();
  });

  it('ticks every 30 min with hour marks', () => {
    const ticks = rulerTicks(day, 200);
    expect(ticks).toHaveLength(48);
    expect(ticks.filter((t) => t.major)).toHaveLength(24);
    expect(ticks[1]).toEqual({ t: day.from + 30 * MINUTE, x: 100, major: false });
  });

  it('asks for a re-render when the window gets wider (grid ResizeObserver)', () => {
    // 1× zoom, mid-day: the cells were rendered for a 505 px track, then the window is maximized (1224 px).
    const scrollLeft = 12 * 200;
    const rendered = renderWindow(visibleWindow(scrollLeft, 505, day, 200), day);
    expect(needsRerender(rendered, visibleWindow(scrollLeft, 505, day, 200), day)).toBe(false);
    expect(needsRerender(rendered, visibleWindow(scrollLeft, 1224, day, 200), day)).toBe(true);
    // Re-rendered for the new width, the visible track is covered again.
    const again = renderWindow(visibleWindow(scrollLeft, 1224, day, 200), day);
    expect(again.to).toBeGreaterThanOrEqual(visibleWindow(scrollLeft, 1224, day, 200).to);
    expect(needsRerender(again, visibleWindow(scrollLeft, 1224, day, 200), day)).toBe(false);
  });

  describe('labels under the now pill', () => {
    // Measured in the app: the pill ("07:36") is ~52 px wide, a tick label ("07:30", 7 px inset) ~42 px.
    const PILL = 52;
    const LABEL = 42;
    const under = (now: number, hourPx: number) => {
      const ticks = rulerTicks(day, hourPx);
      return ticksUnderPill(ticks, nowX(now, day, hourPx)!, PILL, LABEL).map((i) => ticks[i]!.t);
    };
    // Every zoom level, plus the wider TV mode (×1.25).
    const widths = [...ZOOM_LEVELS, ...ZOOM_LEVELS.map((z) => Math.round(z * 1.25))];

    it.each(widths)('hides the half-hour label the pill sits on (%i px/h)', (hourPx) => {
      // The screenshot: the pill at 07:36 over "07:30".
      expect(under(at(7, 36), hourPx)).toEqual([at(7, 30)]);
      expect(under(at(7, 30), hourPx)).toEqual([at(7, 30)]);
      expect(under(at(7, 31), hourPx)).toEqual([at(7, 30)]);
    });

    it.each(widths)('hides the next label when the pill reaches it (%i px/h)', (hourPx) => {
      // One minute before the hour, the pill's right half is over "08:00".
      expect(under(at(7, 59), hourPx)).toEqual([at(8)]);
    });

    it('leaves the labels alone when the pill is between them', () => {
      expect(under(at(7, 45), 300)).toEqual([]);
      expect(under(at(7, 45), 400)).toEqual([]);
      // Never more than the one or two labels around the pill.
      for (const hourPx of widths) for (let m = 0; m < 60; m++) expect(under(at(10, m), hourPx).length).toBeLessThanOrEqual(2);
    });

    it('works at the edges of the day', () => {
      expect(under(at(0), 200)).toEqual([at(0)]);
      expect(under(at(23, 59), 200)).toEqual([]);
    });
  });

  it('picks what a cell can show from its width', () => {
    expect(cellDensity(20)).toBe('min');
    expect(cellDensity(60)).toBe('xs');
    expect(cellDensity(120)).toBe('sm');
    expect(cellDensity(200)).toBe('md');
    expect(cellDensity(400)).toBe('lg');
  });
});

describe('layoutCells', () => {
  // The viewer is in New York (2 h behind São Paulo in December): the channel's days straddle the viewer's midnight.
  const day = toWindow(dayRange(at(10), 0, 'America/New_York'));
  const airings = airingsInRange(kids, programs, day.from - 6 * HOUR, day.to + 6 * HOUR);

  it('clips airings that cross midnight and flags the cut', () => {
    const cells = layoutCells(airings, day, 300);
    const first = cells[0]!;
    expect(first.left).toBe(0);
    expect(first.cutStart).toBe(true); // 00:00–06:00 in São Paulo = 22:00–04:00 in New York
    expect(first.airing.programId).toBe('night');
    const last = cells[cells.length - 1]!;
    expect(last.cutEnd).toBe(true);
    expect(last.left + last.width).toBe(7200);
  });

  it('keeps neighbours touching and covers the whole day', () => {
    const cells = layoutCells(airings, day, 200);
    for (let i = 1; i < cells.length; i++) expect(cells[i]!.left).toBe(cells[i - 1]!.left + cells[i - 1]!.width);
    expect(cells.reduce((sum, c) => sum + c.width, 0)).toBe(4800);
  });

  it('only returns cells overlapping the window', () => {
    const cells = layoutCells(airings, day, 300, { from: at(13), to: at(15) });
    expect(cells.map((c) => c.airing.programId)).toEqual(['night', 'cartoons']);
    expect(cells[1]!.key).toBe(airingKey('chiquinha-kids', at(14)));
  });
});

describe('airings', () => {
  const list = airingsInRange(kids, programs, at(0), at(0, 0, 4));

  it('phases and progress', () => {
    const a = { start: at(14), end: at(16) };
    expect(phaseOf(a, at(13))).toBe('upcoming');
    expect(phaseOf(a, at(14))).toBe('live');
    expect(phaseOf(a, at(16))).toBe('past');
    expect(progressOf(a, at(15))).toBe(0.5);
    expect(progressOf(a, at(20))).toBe(1);
    expect(progressOf({ start: 5, end: 5 }, 5)).toBe(0);
  });

  it('round-trips airing keys', () => {
    expect(parseAiringKey(airingKey('my|weird-id', 123))).toEqual({ channelId: 'my|weird-id', start: 123 });
    expect(parseAiringKey('nope')).toBeNull();
    expect(parseAiringKey('a|12x')).toBeNull();
    expect(parseAiringKey('|12')).toBeNull();
  });

  it('finds the airing at or nearest to a time', () => {
    expect(airingNear(list, at(14, 30))?.programId).toBe('cartoons');
    const sparse: Airing[] = [list[1]!, list[3]!]; // morning, cartoons
    expect(airingNear(sparse, at(13))?.programId).toBe('cartoons');
    expect(airingNear([], at(13))).toBeUndefined();
  });

  it('moves to neighbours', () => {
    expect(neighbourAiring(list, at(14), 1)?.programId).toBe('night');
    expect(neighbourAiring(list, at(14), -1)?.programId).toBe('night');
    expect(neighbourAiring(list, list[0]!.start, -1)).toBeUndefined();
    expect(neighbourAiring(list, 42, 1)).toBeUndefined();
  });

  it('knows the next boundary after now', () => {
    expect(nextBoundary([list], at(13))).toBe(at(14));
    expect(nextBoundary([list], at(14, 10))).toBe(at(16));
    expect(nextBoundary([], at(14))).toBe(Infinity);
  });

  it('finds the airing containing an instant', () => {
    expect(airingAtTime(kids, programs, at(15, 59))?.programId).toBe('cartoons');
    expect(airingAtTime(kids, programs, at(16))?.programId).toBe('night');
  });

  it('lists the next airings of the same program', () => {
    const now = at(15);
    const live = airingAtTime(kids, programs, now)!;
    const next = nextAirings(kids, programs, live, now);
    expect(next).toHaveLength(5);
    expect(next.every((a) => a.programId === 'cartoons')).toBe(true);
    expect(next[0]!.start).toBe(at(14, 0, 4));
    // A past airing shows what is on air now first.
    const yesterday = airingAtTime(kids, programs, at(15, 0, 2))!;
    expect(nextAirings(kids, programs, yesterday, now)[0]!.start).toBe(live.start);
    // Never beyond the horizon.
    expect(nextAirings(kids, programs, live, now, 99).every((a) => a.start < now + 7 * 24 * HOUR)).toBe(true);
  });
});

describe('channels and filters', () => {
  const all = [kids, tech, calm];

  it('uses the store filters', () => {
    expect(guideChannels(all, state({ category: 'tech' })).map((c) => c.id)).toEqual(['tech-talks']);
    expect(guideChannels(all, state({ langFilter: 'pt' })).map((c) => c.id)).toEqual(['chiquinha-kids', 'lofi']);
    expect(guideChannels(all, state({ calmOnly: true })).map((c) => c.id)).toEqual(['lofi']);
    expect(guideChannels(all, state({ category: 'favorites', favorites: ['tech-talks'] })).map((c) => c.id)).toEqual(['tech-talks']);
  });

  it('ignores the hidden filters in kids mode (only kids channels)', () => {
    expect(guideChannels(all, state({ kids: true, category: 'tech', calmOnly: true })).map((c) => c.id)).toEqual(['chiquinha-kids']);
  });

  it('reports active filters', () => {
    expect(hasActiveFilters(state())).toBe(false);
    expect(hasActiveFilters(state({ calmOnly: true }))).toBe(true);
  });

  it('offers only categories that have channels (plus the selected one)', () => {
    const cats: Category[] = (['kids', 'tech', 'science', 'music', 'mine'] as const).map((id) => ({
      id,
      label: { pt: id, en: id },
      emoji: '*',
      color: '#000',
    }));
    expect(categoryOptions(cats, all).map((c) => c.id)).toEqual(['kids', 'tech', 'music']);
    expect(categoryOptions(cats, all, 'mine').map((c) => c.id)).toEqual(['kids', 'tech', 'music', 'mine']);
  });

  it('finds a channel by number or id', () => {
    expect(findChannel(all, '201')?.id).toBe('tech-talks');
    expect(findChannel(all, ' lofi ')?.id).toBe('lofi');
    expect(findChannel(all, '999')).toBeUndefined();
  });

  it('resolves the view', () => {
    expect(resolveView('auto', true, false)).toBe('list');
    expect(resolveView('auto', false, false)).toBe('grid');
    expect(resolveView('grid', true, false)).toBe('grid');
    expect(resolveView('grid', false, true)).toBe('list');
  });

  it('kids mode: no outbound links, no sharing, no reminders (attribution is text only)', () => {
    expect(guideOffers(true)).toEqual({
      youtubeLinks: false,
      creatorLink: false,
      calendar: false,
      share: false,
      reminders: false,
      print: false,
      editChannel: false,
    });
    expect(Object.values(guideOffers(false)).every(Boolean)).toBe(true);
  });
});

describe('deep links', () => {
  it('parses ms, seconds and ISO instants', () => {
    expect(parseInstant('1764792000000')).toBe(1764792000000);
    expect(parseInstant('1764792000')).toBe(1764792000000);
    expect(parseInstant('2026-12-03T14:00:00-03:00')).toBe(at(14));
    expect(parseInstant('')).toBeNull();
    expect(parseInstant('amanhã')).toBeNull();
    expect(parseInstant('12')).toBeNull();
  });

  it('reads ISO dates without an offset in the channel zone, whatever the device zone', () => {
    // Date only: 00:00 of that date on the channel's wall clock (not UTC midnight = 21:00 of the day before).
    expect(parseInstant('2026-12-05')).toBe(at(0, 0, 5));
    expect(parseInstant('2026-12-05T10:00')).toBe(at(10, 0, 5));
    expect(parseInstant('2026-12-05T10:00:30')).toBe(at(10, 0, 5) + 30_000);
    expect(parseInstant('2026-12-05 10:00')).toBe(at(10, 0, 5));
    // Another channel zone.
    expect(parseInstant('2026-12-05T10:00', 'Asia/Tokyo')).toBe(zonedToEpoch(2026, 12, 5, 600, 'Asia/Tokyo'));
    // An explicit offset or Z still wins.
    expect(parseInstant('2026-12-05T10:00Z')).toBe(Date.UTC(2026, 11, 5, 10));
    expect(parseInstant('2026-12-05T10:00:00+09:00', 'America/Sao_Paulo')).toBe(Date.UTC(2026, 11, 5, 1));
    expect(parseInstant('2026-12-05 10:00-0300')).toBe(at(10, 0, 5));
    // Not a date.
    expect(parseInstant('2026-13-45')).toBeNull();
    expect(parseInstant('2026-12-05T25:00')).toBeNull();
    expect(parseInstant('2026-12-05Tlater')).toBeNull();
  });

  it('passes the channel zone through ?em=', () => {
    expect(parseDeepLink('?canal=101&em=2026-12-05')).toEqual({ at: at(0, 0, 5), channel: '101' });
    expect(parseDeepLink('?em=2026-12-05T10:00', 'Asia/Tokyo')?.at).toBe(zonedToEpoch(2026, 12, 5, 600, 'Asia/Tokyo'));
  });

  it('reads ?em= and ?canal=', () => {
    expect(parseDeepLink('?canal=101&em=2026-12-03T14:00:00-03:00')).toEqual({ at: at(14), channel: '101' });
    expect(parseDeepLink('?em=1764792000000')).toEqual({ at: 1764792000000, channel: null });
    expect(parseDeepLink('?canal=101')).toBeNull();
  });

  it('builds share links with only canal + em', () => {
    const url = shareUrl('https://x.github.io/chiquinhatv/kids/?t=2026-01-01&canal=5#c=v1.abc', 101, at(14));
    expect(url).toBe(`https://x.github.io/chiquinhatv/kids/?canal=101&em=${at(14)}`);
  });

  it('drops ?em= after use', () => {
    expect(withoutInstant('https://x.dev/?canal=101&em=123')).toBe('https://x.dev/?canal=101');
  });
});

describe('untrusted data', () => {
  it('accepts only hex colors', () => {
    expect(safeColor('#ffe4e4')).toBe('#ffe4e4');
    expect(safeColor(' #ABC ')).toBe('#ABC');
    expect(safeColor('red; background: url(x)')).toBeNull();
    expect(safeColor(undefined)).toBeNull();
  });

  it('falls back to a tinted category color', () => {
    const cat: Category = { id: 'kids', label: { pt: 'k', en: 'k' }, emoji: '', color: '#23855a' };
    expect(cellColor(programs.morning, cat)).toEqual({ color: '#ffe4e4', tinted: false });
    expect(cellColor(programs.cartoons, cat)).toEqual({ color: '#23855a', tinted: true });
    expect(cellColor(undefined, undefined)).toEqual({ color: null, tinted: true });
  });

  it('accepts only http(s) links', () => {
    expect(safeHttpUrl('https://www.youtube.com/@LofiGirl')).toBe('https://www.youtube.com/@LofiGirl');
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('not a url')).toBeNull();
  });

  it('builds YouTube URLs only for valid ids', () => {
    expect(isVideoId('jfKfPfyJRdk')).toBe(true);
    expect(isVideoId('bad id"><')).toBe(false);
    expect(thumbUrl('jfKfPfyJRdk')).toBe('https://i.ytimg.com/vi/jfKfPfyJRdk/mqdefault.jpg');
    expect(thumbUrl('../../evil')).toBeNull();
    expect(watchUrl('jfKfPfyJRdk', 75.9)).toBe('https://www.youtube.com/watch?v=jfKfPfyJRdk&t=75s');
    expect(watchUrl('jfKfPfyJRdk', 0.4)).toBe('https://www.youtube.com/watch?v=jfKfPfyJRdk');
    expect(watchUrl('nope')).toBeNull();
  });
});
