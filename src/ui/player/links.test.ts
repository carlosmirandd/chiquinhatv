import { describe, expect, it } from 'vitest';
import {
  channelShareUrl,
  cleanNote,
  countdown,
  githubIssueUrl,
  livePosition,
  minutesUntil,
  progressRatio,
  remainingTime,
  repoFileUrl,
  REPORT_NOTE_MAX,
  reportPayload,
  safeHttpUrl,
  youtubeThumbnailUrl,
  youtubeWatchUrl,
  type ReportLabels,
  type ReportSnapshot,
} from './links';

describe('safeHttpUrl', () => {
  it('keeps absolute http(s) URLs', () => {
    expect(safeHttpUrl('https://www.youtube.com/@LofiGirl')).toBe('https://www.youtube.com/@LofiGirl');
    expect(safeHttpUrl('  http://example.com/a  ')).toBe('http://example.com/a');
  });
  it('rejects scripts, data URLs, relative paths and empty values', () => {
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('JaVaScRiPt:alert(1)')).toBeNull();
    expect(safeHttpUrl('data:text/html,<b>x</b>')).toBeNull();
    expect(safeHttpUrl('/relative')).toBeNull();
    expect(safeHttpUrl('')).toBeNull();
    expect(safeHttpUrl(undefined)).toBeNull();
  });
});

describe('youtubeWatchUrl', () => {
  it('adds the floored second as &t=<n>s', () => {
    expect(youtubeWatchUrl('dQw4w9WgXcQ', 125.9)).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=125s');
    expect(youtubeWatchUrl('dQw4w9WgXcQ', 0)).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=0s');
  });
  it('never goes negative and omits t for live streams', () => {
    expect(youtubeWatchUrl('abc', -3)).toBe('https://www.youtube.com/watch?v=abc&t=0s');
    expect(youtubeWatchUrl('abc', null)).toBe('https://www.youtube.com/watch?v=abc');
    expect(youtubeWatchUrl('abc')).toBe('https://www.youtube.com/watch?v=abc');
    expect(youtubeWatchUrl('abc', Number.NaN)).toBe('https://www.youtube.com/watch?v=abc');
  });
  it('encodes hostile ids instead of breaking the query', () => {
    const url = new URL(youtubeWatchUrl('a&b=c', 5));
    expect(url.searchParams.get('v')).toBe('a&b=c');
    expect(url.searchParams.get('t')).toBe('5s');
  });
});

describe('other URLs', () => {
  it('builds the static thumbnail URL', () => {
    expect(youtubeThumbnailUrl('jfKfPfyJRdk')).toBe('https://i.ytimg.com/vi/jfKfPfyJRdk/mqdefault.jpg');
    expect(youtubeThumbnailUrl('a/b')).toBe('https://i.ytimg.com/vi/a%2Fb/mqdefault.jpg');
  });
  it('builds a share link with only ?canal=', () => {
    expect(
      channelShareUrl('https://u.github.io/chiquinhatv/?canal=101&t=2026-12-03T10:00:00Z#c=x', 401),
    ).toBe('https://u.github.io/chiquinhatv/?canal=401');
    expect(channelShareUrl('https://u.github.io/chiquinhatv/kids/', 101)).toBe(
      'https://u.github.io/chiquinhatv/kids/?canal=101',
    );
  });
  it('points to repository files', () => {
    expect(repoFileUrl('https://github.com/o/r/', 'docs/SETUP.md')).toBe(
      'https://github.com/o/r/blob/main/docs/SETUP.md',
    );
    expect(repoFileUrl('https://github.com/o/r', '/docs/SETUP.md', 'dev')).toBe(
      'https://github.com/o/r/blob/dev/docs/SETUP.md',
    );
  });
});

describe('live position and progress', () => {
  const t0 = Date.UTC(2026, 11, 3, 22, 0, 0);
  it('measures the elapsed time inside the episode', () => {
    expect(livePosition({ episodeStart: t0, playFrom: 0, offset: 0 }, t0 + 90_500)).toBeCloseTo(90.5);
    expect(livePosition({ episodeStart: t0, playFrom: 0, offset: 0 }, t0 - 5000)).toBe(0);
  });
  it('follows the stand-in start point when the scheduled video was replaced', () => {
    const slot = {
      episodeStart: t0,
      playFrom: 30,
      offset: 400,
      replaced: { id: 'x', title: 'x', duration: 900 },
    };
    // 400 s into the slot when resolved; 10 s later the stand-in is at 30 + 10.
    expect(livePosition(slot, t0 + 410_000)).toBeCloseTo(40);
  });
  it('clamps the progress ratio', () => {
    expect(progressRatio(0, 100, 25)).toBe(0.25);
    expect(progressRatio(0, 100, -10)).toBe(0);
    expect(progressRatio(0, 100, 500)).toBe(1);
    expect(progressRatio(100, 100, 100)).toBe(0);
  });
  it('rounds the time left up to the minute', () => {
    expect(remainingTime(t0 + 17.5 * 60_000, t0)).toEqual({ hours: 0, minutes: 18, underAMinute: false });
    expect(remainingTime(t0 + (2 * 60 + 5) * 60_000, t0)).toEqual({
      hours: 2,
      minutes: 5,
      underAMinute: false,
    });
    expect(remainingTime(t0 + 60 * 60_000, t0)).toEqual({ hours: 1, minutes: 0, underAMinute: false });
    expect(remainingTime(t0 + 59_000, t0)).toEqual({ hours: 0, minutes: 0, underAMinute: true });
    expect(remainingTime(t0 - 1, t0).underAMinute).toBe(true);
  });
  it('counts minutes and seconds down', () => {
    expect(minutesUntil(t0 + 61_000, t0)).toBe(2);
    expect(minutesUntil(t0 - 61_000, t0)).toBe(0);
    expect(countdown(t0 + 42_200, t0)).toBe('0:43');
    expect(countdown(t0 + 3_723_000, t0)).toBe('1:02:03');
    expect(countdown(t0 - 1000, t0)).toBe('0:00');
  });
});

describe('problem reports', () => {
  const snap: ReportSnapshot = {
    channelId: 'lofi-estudo',
    channelNumber: 401,
    channelName: 'Lo-fi Estudo',
    programId: 'lofi_radio',
    programTitle: 'Rádio Lo-fi 24h',
    videoId: 'jfKfPfyJRdk',
    videoTitle: 'lofi hip hop radio',
    videoSeconds: 61.7,
    at: Date.UTC(2026, 11, 3, 22, 10, 5),
    localTime: '03/12/2026 19:10',
  };
  const labels: ReportLabels = {
    title: '[Canal 401] Vídeo não toca',
    kind: 'Tipo',
    kindValue: 'Vídeo não toca',
    channel: 'Canal',
    program: 'Programa',
    video: 'Vídeo',
    time: 'Horário',
    note: 'Detalhes',
  };

  it('prefills a GitHub issue with what was on air', () => {
    const url = new URL(
      githubIssueUrl('https://github.com/o/chiquinhatv/', snap, '  travou no começo  ', labels),
    );
    expect(url.origin + url.pathname).toBe('https://github.com/o/chiquinhatv/issues/new');
    expect(url.searchParams.get('title')).toBe('[Canal 401] Vídeo não toca');
    const body = url.searchParams.get('body')!;
    expect(body).toContain('**Tipo:** Vídeo não toca');
    expect(body).toContain('**Canal:** 401 · Lo-fi Estudo (`lofi-estudo`)');
    expect(body).toContain('**Programa:** Rádio Lo-fi 24h (`lofi_radio`)');
    expect(body).toContain('https://www.youtube.com/watch?v=jfKfPfyJRdk&t=61s');
    expect(body).toContain('2026-12-03T22:10:05.000Z · 03/12/2026 19:10');
    expect(body).toContain('**Detalhes:**\n\ntravou no começo');
  });

  it('leaves out what is unknown', () => {
    const minimal: ReportSnapshot = { channelId: 'x', channelNumber: 900, channelName: 'Meu canal', at: 0 };
    const body = new URL(githubIssueUrl('https://github.com/o/r', minimal, '', labels)).searchParams.get(
      'body',
    )!;
    expect(body).not.toContain('Programa');
    expect(body).not.toContain('Vídeo:');
    expect(body).not.toContain('Detalhes');
  });

  it('builds the Worker payload of the contract', () => {
    expect(reportPayload(snap, 'broken', '')).toEqual({
      channelId: 'lofi-estudo',
      programId: 'lofi_radio',
      videoId: 'jfKfPfyJRdk',
      kind: 'broken',
    });
    expect(
      reportPayload({ channelId: 'x', channelNumber: 1, channelName: 'x', at: 0 }, 'other', ' oi '),
    ).toEqual({
      channelId: 'x',
      kind: 'other',
      note: 'oi',
    });
  });

  it('caps and normalizes notes', () => {
    expect(cleanNote('a\r\nb')).toBe('a\nb');
    expect(cleanNote('x'.repeat(REPORT_NOTE_MAX + 50))).toHaveLength(REPORT_NOTE_MAX);
    expect(cleanNote(undefined)).toBe('');
  });
});
