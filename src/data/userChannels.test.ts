import { describe, expect, it } from 'vitest';
import { resolveSlot } from '../core/schedule';
import { zonedToEpoch } from '../core/time';
import {
  applyVideoInfo,
  cleanEmoji,
  cleanText,
  duplicateChannel,
  ESTIMATED_DURATION,
  expireDurationCache,
  expireMetadata,
  learnDuration,
  loadUserChannels,
  MAX_DATA_AGE_MS,
  newChannelId,
  nextFreeNumber,
  normalizeChannel,
  parseSourceKey,
  programId,
  rememberDuration,
  resolveNumberConflicts,
  sanitizeChannel,
  sanitizeDurationCache,
  serializeUserChannels,
  staleVideoIds,
  toGradeContent,
  videoStats,
  type UserChannel,
} from './userChannels';

/** Right-to-left override: a classic trick to spoof names. */
const RLO = String.fromCodePoint(0x202e);

const TZ = 'America/Sao_Paulo';
const NOW = Date.parse('2026-12-03T15:00:00-03:00');
const DAY = 86_400_000;

const ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd'];
const LIST = 'PL1234567890abcdef';

function channel(over: Partial<UserChannel> = {}): UserChannel {
  return {
    id: 'u-test1234',
    number: 900,
    name: 'Desenhos da Ana',
    emoji: '🦕',
    color: '#ffd6dc',
    lang: 'pt',
    timezone: TZ,
    mode: 'loop',
    sources: [
      { type: 'playlist', id: LIST },
      { type: 'video', id: ids[3]! },
    ],
    videos: [
      { id: ids[0]!, src: `p:${LIST}`, duration: 300, durationAt: NOW },
      { id: ids[1]!, src: `p:${LIST}`, duration: 600, durationAt: NOW },
      { id: ids[2]!, src: `p:${LIST}` },
      { id: ids[3]!, src: `v:${ids[3]}`, duration: 120, durationAt: NOW },
    ],
    programs: [
      { slot: 'all', title: '', sources: [] },
      { slot: 'night', title: '', sources: [] },
      { slot: 'morning', title: 'Manhã dos dinos', sources: [`p:${LIST}`] },
      { slot: 'afternoon', title: '', sources: [`v:${ids[3]}`] },
      { slot: 'evening', title: '', sources: [] },
    ],
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

const opts = { untitled: (n: number) => `Vídeo ${n}` };

describe('text and emoji sanitizing', () => {
  it('removes control and bidi characters, collapses spaces and caps length', () => {
    expect(cleanText(`  Ana${RLO}\u0000 \n TV  `, 40)).toBe('Ana TV');
    expect(cleanText('x'.repeat(50), 40)).toHaveLength(40);
    expect(cleanText(42, 40)).toBe('');
    // Emoji are counted as one character each and never split.
    expect(cleanText('🦕'.repeat(5), 3)).toBe('🦕🦕🦕');
  });

  it('accepts emoji sequences only', () => {
    expect(cleanEmoji('🦕')).toBe('🦕');
    expect(cleanEmoji('✈️')).toBe('✈️');
    expect(cleanEmoji('👩‍🚀')).toBe('👩‍🚀');
    expect(cleanEmoji('🇧🇷')).toBe('🇧🇷');
    expect(cleanEmoji('A')).toBeNull();
    expect(cleanEmoji('1')).toBeNull();
    expect(cleanEmoji('<b>')).toBeNull();
    expect(cleanEmoji('🦕'.repeat(9))).toBeNull();
  });
});

describe('ids and numbers', () => {
  it('creates u- ids', () => {
    expect(newChannelId()).toMatch(/^u-[a-z0-9]{8}$/);
    expect(newChannelId(() => 0)).toBe('u-aaaaaaaa');
  });

  it('finds the first free number from 901', () => {
    expect(nextFreeNumber([])).toBe(901);
    expect(nextFreeNumber([901, 902, 904])).toBe(903);
    expect(nextFreeNumber([901], 900)).toBe(900);
  });

  it('parses source keys strictly', () => {
    expect(parseSourceKey(`p:${LIST}`)).toEqual({ type: 'playlist', id: LIST });
    expect(parseSourceKey(`v:${ids[0]}`)).toEqual({ type: 'video', id: ids[0] });
    expect(parseSourceKey('v:short')).toBeNull();
    expect(parseSourceKey('x:aaaaaaaaaaa')).toBeNull();
  });

  it('moves channels off numbers taken by curated channels', () => {
    const a = channel({ id: 'u-aaaa1111', number: 900 });
    const b = channel({ id: 'u-bbbb2222', number: 901 });
    expect(resolveNumberConflicts([a, b], [101, 102])).toEqual([a, b]);
    const fixed = resolveNumberConflicts([a, b], [900]);
    expect(fixed.map((c) => c.number)).toEqual([901, 902]);
  });
});

describe('stored data', () => {
  it('round-trips through the storage format', () => {
    const ch = channel();
    const loaded = loadUserChannels(JSON.parse(JSON.stringify(serializeUserChannels([ch]))), NOW, TZ);
    expect(loaded).toEqual([ch]);
  });

  it('ignores corrupt files, unknown versions and invalid channels', () => {
    expect(loadUserChannels(null, NOW, TZ)).toEqual([]);
    expect(loadUserChannels('garbage', NOW, TZ)).toEqual([]);
    expect(loadUserChannels({ version: 2, channels: [channel()] }, NOW, TZ)).toEqual([]);
    const bad = [
      { ...channel(), id: 'not-an-id' },
      { ...channel(), name: '   ' },
      { ...channel(), number: 12 },
      { ...channel(), videos: [] },
      42,
      null,
    ];
    expect(loadUserChannels({ version: 1, channels: bad }, NOW, TZ)).toEqual([]);
  });

  it('de-duplicates ids and numbers', () => {
    const a = channel({ id: 'u-aaaa1111' });
    const b = channel({ id: 'u-bbbb2222' });
    const loaded = loadUserChannels({ version: 1, channels: [a, a, b] }, NOW, TZ);
    expect(loaded.map((c) => [c.id, c.number])).toEqual([
      ['u-aaaa1111', 900],
      ['u-bbbb2222', 901],
    ]);
  });

  it('falls back for bad emoji, color, language and timezone', () => {
    const ch = sanitizeChannel({ ...channel(), emoji: 'x', color: 'red', lang: 'fr', timezone: 'Mars/Base' }, NOW, 'UTC');
    expect(ch).toMatchObject({ emoji: '📺', color: '#cdeafe', lang: 'pt', timezone: 'UTC' });
  });

  it('drops videos with bad ids or unknown sources and sources nobody uses', () => {
    const raw = channel({
      sources: [
        { type: 'playlist', id: LIST },
        { type: 'video', id: ids[3]! },
        { type: 'playlist', id: 'PLunused000000000' },
      ],
      videos: [
        { id: ids[0]!, src: `p:${LIST}` },
        { id: 'bad', src: `p:${LIST}` },
        { id: ids[1]!, src: 'p:PLmissing00000000' },
        { id: ids[0]!, src: `p:${LIST}` },
      ],
    });
    const ch = sanitizeChannel(raw, NOW, TZ)!;
    expect(ch.videos.map((v) => v.id)).toEqual([ids[0]]);
    expect(ch.sources).toEqual([{ type: 'playlist', id: LIST }]);
    expect(ch.programs.find((p) => p.slot === 'afternoon')?.sources).toEqual([]);
  });

  it('forgets YouTube metadata older than 30 days', () => {
    const old = NOW - MAX_DATA_AGE_MS - DAY;
    const raw = channel({
      videos: [
        { id: ids[0]!, src: `p:${LIST}`, title: 'Old title', author: 'Old author', fetchedAt: old, duration: 300, durationAt: old },
        { id: ids[1]!, src: `p:${LIST}`, title: 'Fresh', fetchedAt: NOW - DAY, duration: 200, durationAt: NOW - DAY },
      ],
    });
    const ch = sanitizeChannel(raw, NOW, TZ)!;
    expect(ch.videos[0]).toEqual({ id: ids[0], src: `p:${LIST}` });
    expect(ch.videos[1]).toEqual({ id: ids[1], src: `p:${LIST}`, title: 'Fresh', fetchedAt: NOW - DAY, duration: 200, durationAt: NOW - DAY });
  });

  it('never keeps a title without a timestamp', () => {
    const raw = channel({ videos: [{ id: ids[0]!, src: `p:${LIST}`, title: 'Untimed' }] });
    expect(sanitizeChannel(raw, NOW, TZ)!.videos[0]).toEqual({ id: ids[0], src: `p:${LIST}` });
  });

  it('forgets YouTube metadata that expires while the app stays open', () => {
    const fetched = NOW - DAY;
    const ch = channel({
      sources: [
        { type: 'playlist', id: LIST, title: 'Playlist', fetchedAt: fetched },
        { type: 'video', id: ids[3]! },
      ],
      videos: [
        { id: ids[0]!, src: `p:${LIST}`, title: 'Title', author: 'Author', fetchedAt: fetched, duration: 300, durationAt: fetched },
        { id: ids[1]!, src: `p:${LIST}`, title: 'Rádio', live: true, fetchedAt: fetched },
        { id: ids[2]!, src: `p:${LIST}`, title: 'Recent', fetchedAt: NOW, duration: 200, durationAt: NOW },
        { id: ids[3]!, src: `v:${ids[3]}` },
      ],
    });
    const chs = [ch];
    // Nothing is old yet: the very same array comes back (nothing to persist).
    expect(expireMetadata(chs, NOW)).toBe(chs);
    expect(expireMetadata(chs, fetched + MAX_DATA_AGE_MS)).toBe(chs);

    // Weeks later, without a reload and without a working Worker.
    const later = NOW + MAX_DATA_AGE_MS - DAY / 2;
    const out = expireMetadata(chs, later);
    expect(out).not.toBe(chs);
    expect(out[0]!.sources).toEqual([
      { type: 'playlist', id: LIST },
      { type: 'video', id: ids[3] },
    ]);
    expect(out[0]!.videos).toEqual([
      { id: ids[0], src: `p:${LIST}` },
      { id: ids[1], src: `p:${LIST}` },
      { id: ids[2], src: `p:${LIST}`, title: 'Recent', fetchedAt: NOW, duration: 200, durationAt: NOW },
      { id: ids[3], src: `v:${ids[3]}` },
    ]);
    // Same result as reloading the page at that moment.
    expect(out).toEqual(loadUserChannels(JSON.parse(JSON.stringify(serializeUserChannels(chs))), later, TZ));
    // The input is not mutated.
    expect(ch.videos[0]!.title).toBe('Title');
    // Channels with nothing old are kept as they are.
    const other = channel({ id: 'u-other999', videos: [{ id: ids[0]!, src: `p:${LIST}` }] });
    expect(expireMetadata([ch, other], later)[1]).toBe(other);
  });

  it('expires the learned-durations cache while the app stays open', () => {
    const cache = { [ids[0]!]: { d: 100, at: NOW }, [ids[1]!]: { d: 200, at: NOW - 20 * DAY } };
    expect(expireDurationCache(cache, NOW)).toBe(cache);
    expect(expireDurationCache(cache, NOW + 15 * DAY)).toEqual({ [ids[0]!]: { d: 100, at: NOW } });
  });
});

describe('toGradeContent', () => {
  it('converts a loop channel to one 24 h program', () => {
    const { channels, programs } = toGradeContent([channel()], opts);
    expect(channels).toHaveLength(1);
    const ch = channels[0]!;
    expect(ch).toMatchObject({
      id: 'u-test1234',
      number: 900,
      name: '🦕 Desenhos da Ana',
      category: 'mine',
      user: true,
      fallback: programId('u-test1234', 'all'),
      schedule: [{ days: 'daily', start: '00:00', end: '24:00', program: 'u_u-test1234_all' }],
    });
    const all = programs['u_u-test1234_all']!;
    expect(all.title).toBe('Desenhos da Ana');
    expect(all.color).toBe('#ffd6dc');
    expect(all.episodes.map((e) => [e.id, e.duration])).toEqual([
      [ids[0], 300],
      [ids[1], 600],
      [ids[2], ESTIMATED_DURATION],
      [ids[3], 120],
    ]);
    expect(all.episodes[2]!.title).toBe('Vídeo 3');
    expect(all.sources).toEqual([
      { type: 'playlist', id: LIST },
      { type: 'video', id: ids[3] },
    ]);
  });

  it('builds period blocks and lets the fallback fill empty periods', () => {
    const { channels, programs } = toGradeContent([channel({ mode: 'periods' })], opts);
    const ch = channels[0]!;
    expect(ch.schedule).toEqual([
      { days: 'daily', start: '06:00', end: '12:00', program: 'u_u-test1234_morning' },
      { days: 'daily', start: '12:00', end: '18:00', program: 'u_u-test1234_afternoon' },
    ]);
    expect(programs['u_u-test1234_morning']!.title).toBe('Manhã dos dinos');
    expect(programs['u_u-test1234_morning']!.episodes.map((e) => e.id)).toEqual(ids.slice(0, 3));
    expect(programs['u_u-test1234_afternoon']!.title).toEqual({ pt: 'Sessão da tarde', en: 'Afternoon session' });

    // The scheduler airs the afternoon program at 14:00 and the fallback ("all") at 21:00.
    const at = (h: number) => zonedToEpoch(2026, 12, 3, h * 60, TZ);
    expect(resolveSlot(ch, programs, at(14))?.airing.programId).toBe('u_u-test1234_afternoon');
    expect(resolveSlot(ch, programs, at(21))?.airing.programId).toBe('u_u-test1234_all');
  });

  it('uses session titles and credits a single creator', () => {
    const meta = (id: string) => ({ title: `T-${id}`, author: 'Canal X', authorUrl: 'https://www.youtube.com/@x' });
    const { programs } = toGradeContent([channel()], { ...opts, meta });
    const all = programs['u_u-test1234_all']!;
    expect(all.episodes[0]!.title).toBe(`T-${ids[0]}`);
    expect(all).toMatchObject({ creator: 'Canal X', creatorUrl: 'https://www.youtube.com/@x' });

    const mixed = (id: string) => ({ author: id === ids[0] ? 'A' : 'B' });
    expect(toGradeContent([channel()], { ...opts, meta: mixed }).programs['u_u-test1234_all']!.creator).toBeUndefined();
  });

  it('marks live videos', () => {
    const ch = channel({ videos: [{ id: ids[0]!, src: `p:${LIST}`, live: true, fetchedAt: NOW, title: 'Rádio' }] });
    const ep = toGradeContent([normalizeChannel(ch)], opts).programs['u_u-test1234_all']!.episodes[0]!;
    expect(ep).toEqual({ id: ids[0], title: 'Rádio', duration: 0, live: true });
  });
});

describe('durations', () => {
  it('sums durations and flags estimates', () => {
    expect(videoStats(channel().videos)).toEqual({ videos: 4, seconds: 300 + 600 + ESTIMATED_DURATION + 120, estimated: true, live: 0 });
  });

  it('heals estimated durations with the one measured by the player', () => {
    const chs = [channel()];
    const r = learnDuration(chs, ids[2]!, 245.4, NOW);
    expect(r.scheduleChanged).toBe(true);
    expect(r.channels[0]!.videos[2]).toMatchObject({ duration: 245, durationAt: NOW });
  });

  it('ignores tiny differences but refreshes old timestamps', () => {
    const chs = [channel()];
    expect(learnDuration(chs, ids[0]!, 301, NOW)).toEqual({ channels: chs, scheduleChanged: false, dirty: false });
    const later = learnDuration(chs, ids[0]!, 301, NOW + 2 * DAY);
    expect(later).toMatchObject({ scheduleChanged: false, dirty: true });
    expect(later.channels[0]!.videos[0]!.durationAt).toBe(NOW + 2 * DAY);
    expect(learnDuration(chs, ids[0]!, 0, NOW).dirty).toBe(false);
    expect(learnDuration(chs, ids[0]!, Number.NaN, NOW).dirty).toBe(false);
  });

  it('applies Worker metadata', () => {
    const infos = new Map([[ids[2]!, { id: ids[2]!, title: 'Título', author: 'Autor', duration: 400 }]]);
    const out = applyVideoInfo([channel()], infos, NOW);
    expect(out[0]!.videos[2]).toEqual({
      id: ids[2],
      src: `p:${LIST}`,
      title: 'Título',
      author: 'Autor',
      fetchedAt: NOW,
      duration: 400,
      durationAt: NOW,
    });
    const same = [channel()];
    expect(applyVideoInfo(same, new Map(), NOW)).toBe(same);
  });

  it('lists videos to re-resolve after 7 days', () => {
    const ch = channel({
      videos: [
        { id: ids[0]!, src: `p:${LIST}`, fetchedAt: NOW - DAY },
        { id: ids[1]!, src: `p:${LIST}`, fetchedAt: NOW - 8 * DAY },
        { id: ids[2]!, src: `p:${LIST}` },
      ],
    });
    expect(staleVideoIds([ch], NOW)).toEqual([ids[1], ids[2]]);
  });

  it('keeps the durations cache valid and bounded', () => {
    const cache = sanitizeDurationCache(
      { [ids[0]!]: { d: 100, at: NOW }, bad: { d: 1, at: NOW }, [ids[1]!]: { d: 100, at: NOW - 40 * DAY }, [ids[2]!]: 'x' },
      NOW,
    );
    expect(cache).toEqual({ [ids[0]!]: { d: 100, at: NOW } });
    expect(rememberDuration(cache, ids[1]!, 99.6, NOW)[ids[1]!]).toEqual({ d: 100, at: NOW });
    expect(rememberDuration(cache, 'nope', 10, NOW)).toBe(cache);
  });
});

describe('duplicateChannel', () => {
  it('copies content under a new identity', () => {
    const src = channel();
    const copy = duplicateChannel(src, { id: 'u-copy0000', number: 901, name: 'Desenhos da Ana (cópia)', now: NOW + 1 });
    expect(copy).toMatchObject({ id: 'u-copy0000', number: 901, name: 'Desenhos da Ana (cópia)', createdAt: NOW + 1 });
    expect(copy.videos).toEqual(src.videos);
    expect(copy.videos).not.toBe(src.videos);
  });
});
