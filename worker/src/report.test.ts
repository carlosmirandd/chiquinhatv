import { describe, expect, it } from 'vitest';
import {
  NOTE_MAX,
  buildReportComment,
  buildReportIssue,
  buildReportTitle,
  parseReport,
  reportKey,
  reportMarker,
  sanitizeNote,
  type ReportInput,
} from './report';

const VID = 'jfKfPfyJRdk';
const base = { channelId: 'lofi-estudo', kind: 'broken' };

describe('parseReport', () => {
  it('accepts a minimal report', () => {
    expect(parseReport(base)).toEqual({ ok: true, report: { channelId: 'lofi-estudo', kind: 'broken' } });
  });

  it('keeps optional fields, sanitizes the note and drops unknown keys', () => {
    const parsed = parseReport({
      ...base,
      programId: 'lofi_radio',
      videoId: VID,
      note: '  travou no meio  ',
      ip: '1.2.3.4',
      ua: 'x',
    });
    expect(parsed).toEqual({
      ok: true,
      report: {
        channelId: 'lofi-estudo',
        programId: 'lofi_radio',
        videoId: VID,
        kind: 'broken',
        note: 'travou no meio',
      },
    });
  });

  it('treats empty optional fields as absent', () => {
    expect(parseReport({ ...base, programId: '', videoId: null, note: '   ' })).toEqual({
      ok: true,
      report: base,
    });
  });

  it.each([
    [null, 'invalid-report'],
    [[], 'invalid-report'],
    ['broken', 'invalid-report'],
    [{ kind: 'broken' }, 'invalid-channel'],
    [{ ...base, channelId: 'Lofi Estudo' }, 'invalid-channel'],
    [{ ...base, channelId: 'a'.repeat(65) }, 'invalid-channel'],
    [{ ...base, programId: 'Lofi-Radio' }, 'invalid-program'],
    [{ ...base, programId: 42 }, 'invalid-program'],
    [{ ...base, videoId: 'short' }, 'invalid-video'],
    [{ ...base, kind: 'spam' }, 'invalid-kind'],
    [{ channelId: 'lofi-estudo' }, 'invalid-kind'],
    [{ ...base, note: 123 }, 'invalid-note'],
    [{ ...base, note: 'x'.repeat(2001) }, 'invalid-note'],
  ])('rejects %j', (raw, error) => expect(parseReport(raw)).toEqual({ ok: false, error }));
});

describe('sanitizeNote', () => {
  it('removes e-mails, phone and document numbers', () => {
    expect(sanitizeNote('me chama em maria.silva+tv@gmail.com')).toBe('me chama em (e-mail removido)');
    expect(sanitizeNote('zap (11) 98765-4321 ok')).toBe('zap (número removido) ok');
    expect(sanitizeNote('meu cpf 123.456.789-09')).toBe('meu cpf (número removido)');
    expect(sanitizeNote('+55 21 3456-7890')).toBe('(número removido)');
  });

  it('keeps times, short numbers and dates', () => {
    expect(sanitizeNote('às 19:55 no canal 401, dia 03/12/2026 (2026-12-03)')).toBe(
      'às 19:55 no canal 401, dia 03/12/2026 (2026-12-03)',
    );
  });

  it('keeps YouTube links and removes any other link', () => {
    expect(sanitizeNote(`veja https://youtu.be/${VID} e https://bit.ly/abc e www.spam.example/x`)).toBe(
      `veja https://youtu.be/${VID} e (link removido) e (link removido)`,
    );
  });

  it('removes links glued to the previous word (GitHub would still link them)', () => {
    expect(sanitizeNote('veja _www.evil.example/login')).toBe('veja _(link removido)');
    expect(sanitizeNote('veja x_https://evil.example/phish')).toBe('veja x_(link removido)');
    expect(sanitizeNote('veja 1https://evil.example/p')).toBe('veja 1(link removido)');
    expect(sanitizeNote(`ver:https://youtu.be/${VID}`)).toBe(`ver:https://youtu.be/${VID}`);
  });

  it('neutralizes @mentions so nobody is notified', () => {
    const out = sanitizeNote('oi @octocat e @github/team');
    expect(out).not.toMatch(/(^|\s)@[a-z]/);
    expect(out).toContain('@\u200boctocat');
  });

  it('strips control and bidi characters, collapses blank lines and spaces', () => {
    expect(sanitizeNote('a\u202eb\u0007c\u200b  d\r\n\r\n\r\n\r\ne\t f')).toBe('abc d\n\ne f');
  });

  it('truncates to the limit with an ellipsis', () => {
    const out = sanitizeNote('á'.repeat(NOTE_MAX + 50));
    expect(Array.from(out)).toHaveLength(NOTE_MAX);
    expect(out.endsWith('…')).toBe(true);
  });
});

describe('report issues', () => {
  const report: ReportInput = {
    channelId: 'lofi-estudo',
    programId: 'lofi_radio',
    videoId: VID,
    kind: 'broken',
    note: 'parou *aqui* <b>x</b> | [link](javascript:x)',
  };
  const ctx = {
    channelNumber: 401,
    channelName: 'Lo-fi Estudo',
    programTitle: 'Rádio Lo-fi 24h',
    videoTitle: 'lofi hip hop radio 📚',
  };
  const when = new Date('2026-12-07T09:30:00Z');

  it('groups reports about the same thing', () => {
    expect(reportKey(report)).toBe(`broken:lofi-estudo:${VID}`);
    expect(reportKey({ channelId: 'x', programId: 'p', kind: 'wrong-time' })).toBe('wrong-time:x:p');
    expect(reportKey({ channelId: 'x', kind: 'other' })).toBe('other:x:*');
  });

  it('builds a descriptive title', () => {
    expect(buildReportTitle(report, ctx)).toBe(
      `Relato: Vídeo não toca — canal 401 · Lo-fi Estudo (vídeo ${VID})`,
    );
    expect(
      buildReportTitle({ channelId: 'lofi-estudo', programId: 'lofi_radio', kind: 'wrong-time' }, null),
    ).toBe('Relato: Horário errado — canal lofi-estudo · lofi_radio');
  });

  it('builds a body with the marker, context, escaped note and the privacy footer', () => {
    const issue = buildReportIssue(report, ctx, when);
    expect(issue.labels).toEqual(['relato']);
    expect(issue.body.startsWith(reportMarker(reportKey(report)))).toBe(true);
    expect(issue.body).toContain('| **Canal** | 401 · Lo-fi Estudo (`lofi-estudo`) |');
    expect(issue.body).toContain(`[\`${VID}\`](https://www.youtube.com/watch?v=${VID})`);
    expect(issue.body).toContain('2026-12-07 09:30 UTC');
    // The note renders literally: no emphasis, HTML, table cells or links.
    expect(issue.body).toContain('> parou \\*aqui\\* \\<b\\>x\\</b\\> \\| \\[link\\](javascript:x)');
    expect(issue.body).toContain('não registra IP');
  });

  it('never includes anything the viewer did not send', () => {
    const body = buildReportIssue({ channelId: 'lofi-estudo', kind: 'other' }, null, when).body;
    expect(body).not.toMatch(/Programa|Vídeo|Observação/);
  });

  it('builds a short comment for repeated reports', () => {
    expect(buildReportComment({ ...report, note: undefined }, when)).toBe(
      'Mais um relato em 2026-12-07 09:30 UTC.',
    );
    expect(buildReportComment(report, when)).toContain('> parou');
  });
});
