import { describe, expect, it } from 'vitest';
import { buildGrade, expandProgram, scheduleIssues, type GradeBuildInput } from './build-grade';
import { programSchema, type Metadata } from './schema';

const now = new Date('2026-12-07T10:00:00.000Z');
const checkedAt = new Date(now.getTime() - 2 * 86_400_000).toISOString();

const LIVE = 'rFZHOHl-L8A';
const ENDED = '1Tl2FtV06qo';
const A = 'aaaaaaaaaaa';
const B = 'bbbbbbbbbbb';
const C = 'ccccccccccc';
const PL = 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf';

type VideoMeta = Metadata['videos'][string];
const video = (duration: number, patch: Partial<VideoMeta> = {}): VideoMeta => ({
  title: `Vídeo de ${duration} s`,
  duration,
  ok: true,
  checkedAt,
  ...patch,
});

const metadata: Metadata = {
  generatedAt: checkedAt,
  playlists: { [PL]: { videoIds: [A, B], checkedAt } },
  videos: {
    [LIVE]: video(0, { live: true }),
    // The stream ended and YouTube kept a 3 h replay: a regular, processed video now.
    [ENDED]: video(10_800),
    [A]: video(1_200),
    [B]: video(3_000),
    [C]: video(600, { ok: false, reason: 'private' }),
  },
};

const program = (raw: Record<string, unknown>) => programSchema.parse({ title: 'P', ...raw });

describe('expandProgram', () => {
  it('airs a curated live source as live only while YouTube still says it is live', () => {
    const { episodes, notes } = expandProgram(
      program({
        sources: [
          { type: 'live', id: LIVE },
          { type: 'live', id: ENDED },
        ],
      }),
      metadata,
      true,
    );
    expect(episodes).toEqual([{ id: LIVE, title: metadata.videos[LIVE]!.title, duration: 0, live: true }]);
    expect(notes).toEqual([expect.stringContaining(`live source ${ENDED} is no longer live`)]);
  });

  it('keeps a video the API reports as live as a live episode', () => {
    const { episodes } = expandProgram(program({ sources: [{ type: 'video', id: LIVE }] }), metadata, true);
    expect(episodes).toEqual([expect.objectContaining({ id: LIVE, live: true, duration: 0 })]);
  });

  it('expands playlists, applies the filter and skips unavailable videos', () => {
    const { episodes, notes } = expandProgram(
      program({
        sources: [
          { type: 'playlist', id: PL },
          { type: 'video', id: C },
        ],
        filter: { minSeconds: 0, maxSeconds: 1_500 },
      }),
      metadata,
      true,
    );
    expect(episodes.map((e) => e.id)).toEqual([A]);
    expect(notes).toEqual([]);
  });

  it('reports a video or live source that has no metadata entry (typo or never synced)', () => {
    const missing = 'zzzzzzzzzzz';
    const { episodes, notes } = expandProgram(
      program({
        sources: [
          { type: 'video', id: missing },
          { type: 'playlist', id: 'PLnotsynced000000' },
        ],
      }),
      metadata,
      true,
    );
    expect(episodes).toEqual([]);
    expect(notes).toHaveLength(2);
    expect(notes).toEqual(
      expect.arrayContaining([
        expect.stringContaining(`video ${missing} is not in metadata.json`),
        expect.stringContaining('playlist PLnotsynced000000 is not in metadata.json'),
      ]),
    );
    // `grade:check` without metadata stays quiet.
    expect(expandProgram(program({ sources: [{ type: 'video', id: missing }] }), metadata, false).notes).toEqual([]);
  });
});

describe('scheduleIssues', () => {
  const block = (start: string, end: string) => ({ start, end });

  it('is empty when the blocks tile the day exactly', () => {
    expect(scheduleIssues([block('12:00', '24:00'), block('00:00', '12:00')])).toEqual([]);
  });

  it('reports an overlap and a gap even when their minutes cancel out', () => {
    // 780 + 660 = 1440 min: the old "sum of minutes" check saw a full day.
    expect(scheduleIssues([block('00:00', '13:00'), block('12:00', '23:00')])).toEqual([
      'overlap 12:00-13:00',
      'gap 23:00-24:00',
    ]);
  });

  it('reports gaps at both ends, between blocks and a block hidden by another', () => {
    expect(scheduleIssues([block('01:00', '05:00'), block('06:00', '22:00'), block('07:00', '08:00')])).toEqual([
      'gap 00:00-01:00',
      'gap 05:00-06:00',
      'overlap 07:00-08:00',
      'gap 22:00-24:00',
    ]);
    expect(scheduleIssues([])).toEqual(['gap 00:00-24:00']);
  });

  it('ignores blocks that end before they start (reported as errors elsewhere)', () => {
    expect(scheduleIssues([block('00:00', '24:00'), block('10:00', '09:00')])).toEqual([]);
  });
});

describe('buildGrade', () => {
  const categories: GradeBuildInput['categories'] = [
    { id: 'music', label: { pt: 'Música', en: 'Music' }, emoji: '🎧', color: '#e03141' },
  ];
  const channel = (patch: Record<string, unknown> = {}) => ({
    id: 'lofi-estudo',
    number: 401,
    name: 'Lo-fi',
    lang: 'multi',
    category: 'music',
    timezone: 'America/Sao_Paulo',
    fallback: 'mixes',
    schedule: [
      { days: 'daily', start: '00:00', end: '12:00', program: 'radio' },
      { days: 'daily', start: '12:00', end: '24:00', program: 'mixes' },
    ],
    programs: {
      radio: { title: 'Rádio', sources: [{ type: 'live', id: LIVE }] },
      mixes: { title: 'Mixes', sources: [{ type: 'playlist', id: PL }] },
    },
    ...patch,
  });
  const build = (raw: unknown, patch: Partial<GradeBuildInput> = {}) =>
    buildGrade({ categories, files: [{ file: '401-lofi-estudo.json', raw }], metadata, hasMetadata: true, now, ...patch });

  it('builds a grade without warnings from a healthy channel', () => {
    const { grade, errors, warnings } = build(channel());
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(grade.generatedAt).toBe(now.toISOString());
    expect(grade.channels.map((c) => c.id)).toEqual(['lofi-estudo']);
    expect(grade.programs.radio!.episodes).toEqual([expect.objectContaining({ id: LIVE, live: true })]);
    expect(grade.programs.mixes!.episodes.map((e) => e.id)).toEqual([A, B]);
  });

  it('only warns when one program lost every video: the fallback airs in its place', () => {
    const { grade, errors, warnings } = build(
      channel({
        programs: {
          radio: { title: 'Rádio', sources: [{ type: 'live', id: ENDED }] },
          mixes: { title: 'Mixes', sources: [{ type: 'playlist', id: PL }] },
        },
      }),
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining(`live source ${ENDED} is no longer live`),
        expect.stringMatching(/program "radio" has no playable episodes.*"mixes"/),
      ]),
    );
    expect(grade.programs.radio!.episodes).toEqual([]);
  });

  it('warns when the fallback is empty and names the program that stands in for it', () => {
    const { errors, warnings } = build(
      channel({
        programs: {
          radio: { title: 'Rádio', sources: [{ type: 'live', id: LIVE }] },
          mixes: { title: 'Mixes', sources: [{ type: 'video', id: C }] },
        },
      }),
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/fallback "mixes" has no playable episodes.*"radio"/)]);
  });

  it('fails when nothing the channel airs is playable, fallback included', () => {
    const { errors } = build(
      channel({
        programs: {
          radio: { title: 'Rádio', sources: [{ type: 'live', id: ENDED }] },
          mixes: { title: 'Mixes', sources: [{ type: 'video', id: C }] },
        },
      }),
    );
    expect(errors).toEqual([expect.stringContaining('nothing playable')]);
  });

  it('does not check episodes without metadata (grade:check in CI)', () => {
    const empty: Metadata = { generatedAt: new Date(0).toISOString(), playlists: {}, videos: {} };
    const { errors, warnings } = build(channel(), { metadata: empty, hasMetadata: false });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('reports schedule gaps and overlaps once for the days that share them', () => {
    const { errors, warnings } = build(
      channel({
        schedule: [
          { days: 'daily', start: '00:00', end: '13:00', program: 'radio' },
          { days: 'daily', start: '12:00', end: '23:00', program: 'mixes' },
        ],
      }),
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/every day: overlap 12:00-13:00.*gap 23:00-24:00/)]);
  });

  it('names the weekdays when only some of them have a problem', () => {
    const { warnings } = build(
      channel({
        schedule: [
          { days: 'daily', start: '00:00', end: '12:00', program: 'radio' },
          { days: 'weekdays', start: '12:00', end: '24:00', program: 'mixes' },
        ],
      }),
    );
    expect(warnings).toEqual([expect.stringMatching(/sun, sat: gap 12:00-24:00/)]);
  });

  it('rejects invalid channel files with the path of each problem', () => {
    const { errors } = build(
      channel({
        programs: {
          radio: { title: 'Rádio', sources: [{ type: 'video', id: 'dQw4w9WgXcQ&t=1' }] },
          mixes: { title: 'Mixes', sources: [{ type: 'playlist', id: PL }] },
        },
      }),
    );
    expect(errors).toEqual([
      '401-lofi-estudo.json: programs.radio.sources.0.id: expected an 11-char YouTube video id',
      'no channels found in data/channels',
    ]);
  });
});
