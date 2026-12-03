/**
 * "Relatar problema": validation of the POST /report payload and the GitHub issue it becomes.
 *
 * Privacy by construction: the issue only carries what the viewer chose to send (channel, program, video, kind and
 * an optional short note). The Worker never writes the IP, user agent, language or time zone anywhere, and the note
 * goes through `sanitizeNote`, which removes e-mails, phone/document numbers, non-YouTube links and @mentions.
 */
import type { ReportContext } from './grade';
import { formatUtc, mdInline, mdQuote, youtubeWatchUrl } from './markdown';
import { VIDEO_ID_RE } from './youtube';

export const REPORT_KINDS = ['broken', 'wrong-time', 'inappropriate', 'other'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export interface ReportInput {
  channelId: string;
  programId?: string;
  videoId?: string;
  kind: ReportKind;
  note?: string;
}

export type ReportError =
  | 'invalid-report'
  | 'invalid-channel'
  | 'invalid-program'
  | 'invalid-video'
  | 'invalid-kind'
  | 'invalid-note';
export type ReportParse = { ok: true; report: ReportInput } | { ok: false; error: ReportError };

export const REPORT_LABEL = 'relato';
/** Longest note kept after sanitizing (the app's field should use the same limit). */
export const NOTE_MAX = 500;
/** Longest note accepted before sanitizing (anything longer is not a genuine report). */
const NOTE_RAW_MAX = 2000;
/** Largest request body accepted by /report. */
export const REPORT_MAX_BYTES = 4096;

const CHANNEL_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PROGRAM_ID_RE = /^[a-z0-9_]{1,64}$/;

const isBlank = (v: unknown): boolean => v === undefined || v === null || v === '';

export function parseReport(raw: unknown): ReportParse {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { ok: false, error: 'invalid-report' };
  const r = raw as Record<string, unknown>;

  if (typeof r.channelId !== 'string' || r.channelId.length > 64 || !CHANNEL_ID_RE.test(r.channelId)) {
    return { ok: false, error: 'invalid-channel' };
  }
  if (!isBlank(r.programId) && (typeof r.programId !== 'string' || !PROGRAM_ID_RE.test(r.programId))) {
    return { ok: false, error: 'invalid-program' };
  }
  if (!isBlank(r.videoId) && (typeof r.videoId !== 'string' || !VIDEO_ID_RE.test(r.videoId))) {
    return { ok: false, error: 'invalid-video' };
  }
  if (typeof r.kind !== 'string' || !(REPORT_KINDS as readonly string[]).includes(r.kind)) {
    return { ok: false, error: 'invalid-kind' };
  }
  if (!isBlank(r.note) && (typeof r.note !== 'string' || r.note.length > NOTE_RAW_MAX)) {
    return { ok: false, error: 'invalid-note' };
  }

  const report: ReportInput = { channelId: r.channelId, kind: r.kind as ReportKind };
  if (typeof r.programId === 'string' && r.programId) report.programId = r.programId;
  if (typeof r.videoId === 'string' && r.videoId) report.videoId = r.videoId;
  const note = typeof r.note === 'string' ? sanitizeNote(r.note) : '';
  if (note) report.note = note;
  return { ok: true, report };
}

// Invisible and bidi-control characters can disguise text; control characters can break the Markdown.
const INVISIBLE_RE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;
/**
 * No `\b` before the scheme: GitHub also links a URL glued to the previous word (`x_https://…`, `1https://…`,
 * `_www.…`), so a URL is removed wherever it starts. markdown.ts breaks any autolink left as a second line of defence.
 */
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"]+/gi;
/** Phone and document numbers: 8+ digits with the usual separators (`(11) 98765-4321`, `123.456.789-09`). */
const NUMBER_RE = /[+(]?\d[\d\s().-]{6,}\d/g;
const DATE_RE = /^(?:\d{4}-\d{2}-\d{2}|\d{2}[.-]\d{2}[.-]\d{4})$/;

function isYouTubeUrl(text: string): boolean {
  try {
    const host = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`).hostname.toLowerCase();
    return /(?:^|\.)(?:youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(host);
  } catch {
    return false;
  }
}

/**
 * Makes a viewer's note safe to publish in a public issue: plain text, no personal data, no links except YouTube
 * (kept as text: `mdQuote` makes sure GitHub does not turn them into links), no @mentions (they would notify GitHub
 * users), at most `max` characters.
 */
export function sanitizeNote(note: string, max = NOTE_MAX): string {
  let text = note.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(INVISIBLE_RE, '');
  text = text.replace(EMAIL_RE, '(e-mail removido)');
  text = text.replace(URL_RE, (url) => (isYouTubeUrl(url) ? url : '(link removido)'));
  text = text.replace(NUMBER_RE, (match) => {
    // Dates are not personal data ("2026-12-03", "03.12.2026"): only the other digits count.
    const digits = match
      .split(/[\s()]+/)
      .filter((token) => !DATE_RE.test(token))
      .join('')
      .replace(/\D/g, '').length;
    return digits >= 8 ? '(número removido)' : match;
  });
  text = text
    .replace(/(^|[^\p{L}\p{N}_])@(?=[\p{L}\p{N}])/gu, '$1@\u200b')
    .replace(/[ \u00a0]{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const chars = Array.from(text);
  return chars.length > max
    ? `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`
    : text;
}

export const KIND_LABELS: Record<ReportKind, string> = {
  broken: 'Vídeo não toca',
  'wrong-time': 'Horário errado',
  inappropriate: 'Conteúdo inadequado',
  other: 'Outro problema',
};

/** Reports about the same thing are grouped in one issue (new ones become comments). */
export function reportKey(report: ReportInput): string {
  return `${report.kind}:${report.channelId}:${report.videoId ?? report.programId ?? '*'}`;
}

export function reportMarker(key: string): string {
  return `<!-- chiquinhatv:report ${key} -->`;
}

function channelLabel(report: ReportInput, ctx: ReportContext | null): string {
  return ctx?.channelNumber
    ? `${ctx.channelNumber} · ${ctx.channelName ?? report.channelId}`
    : report.channelId;
}

export function buildReportTitle(report: ReportInput, ctx: ReportContext | null): string {
  const target = report.videoId
    ? ` (vídeo ${report.videoId})`
    : ctx?.programTitle
      ? ` · ${ctx.programTitle}`
      : report.programId
        ? ` · ${report.programId}`
        : '';
  const title = `Relato: ${KIND_LABELS[report.kind]} — canal ${channelLabel(report, ctx)}${target}`.replace(
    /\s+/g,
    ' ',
  );
  return Array.from(title).length > 120 ? `${Array.from(title).slice(0, 119).join('')}…` : title;
}

function noteSection(report: ReportInput): string[] {
  return report.note ? ['', '**Observação de quem relatou:**', '', mdQuote(report.note)] : [];
}

export function buildReportIssue(
  report: ReportInput,
  ctx: ReportContext | null,
  receivedAt: Date,
): { title: string; body: string; labels: string[] } {
  const rows = [
    `| **Tipo** | ${KIND_LABELS[report.kind]} (\`${report.kind}\`) |`,
    `| **Canal** | ${ctx?.channelNumber ? `${ctx.channelNumber} · ${mdInline(ctx.channelName ?? '', 60)} ` : ''}(\`${report.channelId}\`) |`,
    ...(report.programId
      ? [
          `| **Programa** | ${ctx?.programTitle ? `${mdInline(ctx.programTitle, 60)} ` : ''}(\`${report.programId}\`) |`,
        ]
      : []),
    ...(report.videoId
      ? [
          `| **Vídeo** | [\`${report.videoId}\`](${youtubeWatchUrl(report.videoId)})` +
            `${ctx?.videoTitle ? ` ${mdInline(ctx.videoTitle, 80)}` : ''} |`,
        ]
      : []),
    `| **Recebido em** | ${formatUtc(receivedAt)} |`,
  ];
  const body = [
    reportMarker(reportKey(report)),
    '### Relato enviado pelo app',
    '',
    '| | |',
    '| --- | --- |',
    ...rows,
    ...noteSection(report),
    '',
    '---',
    '<sub>Enviado pelo botão "Relatar problema" da ChiquinhaTV. O Worker não registra IP, conta nem dados do aparelho, ' +
      'e a observação passa por um filtro que remove e-mails, números, links e menções. Relatos iguais viram ' +
      'comentários nesta issue.</sub>',
  ].join('\n');
  return { title: buildReportTitle(report, ctx), body, labels: [REPORT_LABEL] };
}

/** A further report of something that already has an open issue. */
export function buildReportComment(report: ReportInput, receivedAt: Date): string {
  return [`Mais um relato em ${formatUtc(receivedAt)}.`, ...noteSection(report)].join('\n');
}
