import { describe, expect, it } from 'vitest';
import {
  GRADE_ISSUE_MARKER,
  buildAllClearComment,
  buildGradeIssueBody,
  buildGradeUpdateComment,
  collectVideoUsage,
  emptiedPrograms,
  findProblems,
  parseGrade,
  problemIdsFromBody,
  reportContext,
  selectBatch,
  type GradeData,
} from './grade';
import type { VideoCheck } from './youtube';

const A = 'aaaaaaaaaaa';
const B = 'bbbbbbbbbbb';
const C = 'ccccccccccc';
const L = 'jfKfPfyJRdk';

/** A grade.json as the app publishes it (extra fields are ignored by the Worker). */
const rawGrade = {
  version: 1,
  generatedAt: '2026-12-01T00:00:00Z',
  categories: [],
  programs: {
    kids_songs: {
      id: 'kids_songs',
      title: { pt: 'Cantigas | da manhã', en: 'Morning songs' },
      episodes: [
        { id: A, title: 'Música A', duration: 120 },
        { id: B, title: 'Música B', duration: 180 },
        { id: 'not-an-id', title: 'x', duration: 1 },
      ],
    },
    kids_night: { id: 'kids_night', title: 'Ninar', episodes: [{ id: C, title: 'Ninar C', duration: 300 }] },
    lofi_radio: {
      id: 'lofi_radio',
      title: 'Rádio Lo-fi',
      episodes: [{ id: L, title: 'lofi live', duration: 0, live: true }],
    },
    orphan: { id: 'orphan', title: 'Sem canal', episodes: [{ id: 'ddddddddddd', title: 'd', duration: 60 }] },
  },
  channels: [
    {
      id: 'lofi-estudo',
      number: 401,
      name: { pt: 'Lo-fi Estudo', en: 'Lo-fi Study' },
      schedule: [{ days: 'daily', start: '00:00', end: '24:00', program: 'lofi_radio' }],
      fallback: 'lofi_radio',
    },
    {
      id: 'chiquinha-kids',
      number: 101,
      name: 'Chiquinha Kids',
      schedule: [{ days: 'daily', start: '06:00', end: '20:00', program: 'kids_songs' }],
      fallback: 'kids_night',
    },
    {
      id: 'meu-canal',
      number: 900,
      name: 'Meu',
      user: true,
      schedule: [{ program: 'orphan' }],
      fallback: 'orphan',
    },
    { broken: true },
  ],
};

const grade = parseGrade(rawGrade) as GradeData;

const ok = (id: string, live = false): VideoCheck => ({
  id,
  title: id,
  channelTitle: 'c',
  duration: live ? 0 : 60,
  live,
  ok: true,
});
const bad = (id: string, reason: VideoCheck['reason']): VideoCheck => ({
  id,
  title: '',
  channelTitle: '',
  duration: 0,
  live: false,
  ok: false,
  reason,
});

describe('parseGrade', () => {
  it('rejects anything that is not a grade', () => {
    expect(parseGrade(null)).toBeNull();
    expect(parseGrade({ channels: {} })).toBeNull();
    expect(parseGrade('[]')).toBeNull();
  });

  it('keeps valid channels sorted by number, skipping user channels and malformed entries', () => {
    expect(grade.channels.map((c) => c.id)).toEqual(['chiquinha-kids', 'lofi-estudo']);
    expect(grade.channels[0]?.programIds.sort()).toEqual(['kids_night', 'kids_songs']);
    expect(grade.programs.kids_songs?.episodes.map((e) => e.id)).toEqual([A, B]);
    expect(grade.programs.lofi_radio?.episodes[0]?.live).toBe(true);
  });
});

describe('collectVideoUsage', () => {
  it('maps every airable video to its channel and program, ignoring programs no channel airs', () => {
    const usage = collectVideoUsage(grade);
    expect([...usage.keys()].sort()).toEqual([A, B, C, L].sort());
    expect(usage.get(A)).toEqual([
      {
        channelId: 'chiquinha-kids',
        channelNumber: 101,
        channelName: 'Chiquinha Kids',
        programId: 'kids_songs',
        programTitle: 'Cantigas | da manhã',
        videoTitle: 'Música A',
        live: false,
      },
    ]);
    expect(usage.has('ddddddddddd')).toBe(false);
  });
});

describe('reportContext', () => {
  it('describes a report with names from the grade', () => {
    expect(
      reportContext(grade, { channelId: 'chiquinha-kids', programId: 'kids_songs', videoId: B }),
    ).toEqual({
      channelNumber: 101,
      channelName: 'Chiquinha Kids',
      programTitle: 'Cantigas | da manhã',
      videoTitle: 'Música B',
    });
  });

  it('finds the video in any program of the channel when the program is omitted', () => {
    expect(reportContext(grade, { channelId: 'chiquinha-kids', videoId: C })?.videoTitle).toBe('Ninar C');
  });

  it('returns null for channels that are not in the grade (e.g. viewer channels)', () => {
    expect(reportContext(grade, { channelId: 'meu-canal' })).toBeNull();
  });
});

describe('findProblems', () => {
  const usage = collectVideoUsage(grade);

  it('flags unavailable videos and ended live streams, ordered by channel number', () => {
    const checks = new Map([
      [L, ok(L, false)],
      [A, ok(A)],
      [B, bad(B, 'not-embeddable')],
      [C, bad(C, 'region-blocked')],
    ]);
    const problems = findProblems(usage, checks);
    expect(problems.map((p) => [p.videoId, p.reason])).toEqual([
      [C, 'region-blocked'],
      [B, 'not-embeddable'],
      [L, 'live-ended'],
    ]);
  });

  it('is empty when everything is fine', () => {
    expect(
      findProblems(
        usage,
        new Map([
          [A, ok(A)],
          [L, ok(L, true)],
        ]),
      ),
    ).toEqual([]);
  });

  it('detects programs left without any playable video', () => {
    const problems = findProblems(usage, new Map([[C, bad(C, 'not-found')]]));
    expect(emptiedPrograms(grade, problems)).toEqual([
      { programId: 'kids_night', title: 'Ninar', channels: [101] },
    ]);
  });
});

describe('revalidation issue', () => {
  const usage = collectVideoUsage(grade);
  const problems = findProblems(
    usage,
    new Map([
      [B, bad(B, 'region-blocked')],
      [C, bad(C, 'not-found')],
    ]),
  );
  const meta = { checkedAt: new Date('2026-12-07T09:00:00Z'), checked: 4, total: 4, region: 'BR', units: 1 };

  it('lists channel, program, video and reason in a table, with hidden markers', () => {
    const body = buildGradeIssueBody(grade, problems, meta);
    expect(body.startsWith(GRADE_ISSUE_MARKER)).toBe(true);
    // Ordered by channel, then program id: kids_night (C) before kids_songs (B).
    expect(problemIdsFromBody(body)).toEqual([C, B]);
    expect(body).toContain('| Canal | Programa | Vídeo | Motivo |');
    expect(body).toContain(
      `| 101 · Chiquinha Kids | Cantigas \\| da manhã (\`kids_songs\`) | [\`${B}\`](https://www.youtube.com/watch?v=${B}) Música B | Bloqueado na região (BR) |`,
    );
    expect(body).toContain('Removido, privado ou inexistente');
    expect(body).toContain('[!WARNING]');
    expect(body).toContain('Ninar (`kids_night`, canal 101)');
    expect(body).toContain('2026-12-07 09:00 UTC');
    expect(body).not.toContain('revisada em partes');
  });

  it('mentions partial runs', () => {
    expect(buildGradeIssueBody(grade, problems, { ...meta, checked: 2 })).toContain('revisada em partes');
  });

  it('comments only when new problems appear', () => {
    expect(buildGradeUpdateComment(problems, [B, C], meta.checkedAt)).toBeNull();
    const comment = buildGradeUpdateComment(problems, [B, A], meta.checkedAt);
    expect(comment).toContain(`\`${C}\``);
    expect(comment).toContain(`Voltaram ao normal: \`${A}\``);
  });

  it('writes an all-clear comment', () => {
    expect(buildAllClearComment(meta.checkedAt, 1234)).toContain('1.234 vídeos checados');
  });

  it('ignores a missing or forged id marker', () => {
    expect(problemIdsFromBody(null)).toEqual([]);
    expect(problemIdsFromBody('<!-- chiquinhatv:ids x,yyyyyyyyyyy -->')).toEqual(['yyyyyyyyyyy']);
  });
});

describe('selectBatch', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `id${i}`);

  it('returns everything when it fits', () => expect(selectBatch(ids, 10, 3)).toEqual(ids));

  it('rotates a window with the seed and covers every id over the weeks', () => {
    const seen = new Set<string>();
    for (let week = 0; week < 5; week++) {
      const batch = selectBatch(ids, 4, week);
      expect(batch).toHaveLength(4);
      batch.forEach((id) => seen.add(id));
    }
    expect(seen.size).toBe(10);
  });

  it('always includes the priority ids first', () => {
    const batch = selectBatch(ids, 3, 0, ['id9', 'unknown']);
    expect(batch[0]).toBe('id9');
    expect(batch).toHaveLength(3);
  });
});

describe('revalidation issue size (GitHub refuses bodies over 65,536 characters)', () => {
  const meta = {
    checkedAt: new Date('2026-12-07T09:00:00Z'),
    checked: 2000,
    total: 2000,
    region: 'BR',
    units: 40,
  };
  const ids = Array.from({ length: 2000 }, (_, i) => `v${String(i).padStart(10, '0')}`);
  const broken = (g: GradeData, which = ids) =>
    findProblems(collectVideoUsage(g), new Map(which.map((id) => [id, bad(id, 'not-found')])));

  it('stays under the limit in a mass-breakage week, even with titles full of escaped characters', () => {
    const big: GradeData = {
      channels: [{ id: 'c', number: 101, name: '|'.repeat(60), programIds: ['p'] }],
      programs: {
        p: {
          id: 'p',
          title: '_'.repeat(80),
          episodes: ids.map((id) => ({ id, title: '*'.repeat(100), live: false })),
        },
      },
    };
    const body = buildGradeIssueBody(big, broken(big), meta);
    expect(body.length).toBeLessThanOrEqual(60_000);
    expect(body).toContain('**O que fazer**');
    expect(body).toMatch(/…e mais [\d.]+ linhas\./);
    // The hidden list is capped too: ids beyond it simply count as new next week.
    const kept = problemIdsFromBody(body);
    expect(kept).toHaveLength(1500);
    expect(kept).toEqual(ids.slice(0, 1500));
  });

  it('caps the list of emptied programs', () => {
    const many: GradeData = {
      channels: [{ id: 'c', number: 101, name: 'Canal', programIds: ids.map((_, i) => `programa_${i}`) }],
      programs: Object.fromEntries(
        ids.map((id, i) => [
          `programa_${i}`,
          {
            id: `programa_${i}`,
            title: `Programa ${i} ${'#'.repeat(40)}`,
            episodes: [{ id, title: id, live: false }],
          },
        ]),
      ),
    };
    const body = buildGradeIssueBody(many, broken(many), meta);
    expect(body.length).toBeLessThanOrEqual(60_000);
    expect(body).toContain('[!WARNING]');
    expect(body).toMatch(/> …e mais [\d.]+ programas\./);
  });

  it('reads back a full (untruncated) list as before', () => {
    const small = broken(
      {
        channels: [{ id: 'c', number: 101, name: 'Canal', programIds: ['p'] }],
        programs: { p: { id: 'p', title: 'P', episodes: ids.map((id) => ({ id, title: id, live: false })) } },
      },
      ids.slice(0, 3),
    );
    expect(problemIdsFromBody(buildGradeIssueBody(grade, small, meta))).toEqual(ids.slice(0, 3));
  });
});
