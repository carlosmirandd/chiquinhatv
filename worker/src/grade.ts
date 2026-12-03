/**
 * Reading the published grade.json (fetched from `GRADE_URL`) and turning revalidation results into one GitHub
 * issue. Pure functions only; the orchestration lives in revalidate.ts.
 *
 * The Worker does not import the app's types on purpose: grade.json comes over the network, so it is validated
 * structurally here and only the fields the Worker needs are kept.
 */
import { formatUtc, mdInline, textPt, youtubeWatchUrl, type Text } from './markdown';
import { VIDEO_ID_RE, type UnavailableReason, type VideoCheck } from './youtube';

export interface GradeEpisode {
  id: string;
  title: string;
  live: boolean;
}

export interface GradeProgram {
  id: string;
  title: Text;
  episodes: GradeEpisode[];
}

export interface GradeChannel {
  id: string;
  number: number;
  name: Text;
  /** Programs that can air on the channel (schedule blocks + fallback). */
  programIds: string[];
}

export interface GradeData {
  channels: GradeChannel[];
  programs: Record<string, GradeProgram>;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is Text =>
  typeof v === 'string' || (isRecord(v) && typeof v.pt === 'string' && typeof v.en === 'string');

/** Structural validation of grade.json; malformed channels/programs/episodes are skipped, not fatal. */
export function parseGrade(raw: unknown): GradeData | null {
  if (!isRecord(raw) || !Array.isArray(raw.channels) || !isRecord(raw.programs)) return null;

  const programs: Record<string, GradeProgram> = {};
  for (const [id, p] of Object.entries(raw.programs)) {
    if (!isRecord(p) || !Array.isArray(p.episodes)) continue;
    const episodes: GradeEpisode[] = [];
    for (const e of p.episodes) {
      if (!isRecord(e) || typeof e.id !== 'string' || !VIDEO_ID_RE.test(e.id)) continue;
      episodes.push({ id: e.id, title: typeof e.title === 'string' ? e.title : '', live: e.live === true });
    }
    programs[id] = { id, title: isText(p.title) ? p.title : id, episodes };
  }

  const channels: GradeChannel[] = [];
  for (const c of raw.channels) {
    if (!isRecord(c) || typeof c.id !== 'string' || typeof c.number !== 'number' || c.user === true) continue;
    const programIds = new Set<string>();
    if (Array.isArray(c.schedule)) {
      for (const block of c.schedule)
        if (isRecord(block) && typeof block.program === 'string') programIds.add(block.program);
    }
    if (typeof c.fallback === 'string') programIds.add(c.fallback);
    channels.push({
      id: c.id,
      number: c.number,
      name: isText(c.name) ? c.name : c.id,
      programIds: [...programIds],
    });
  }
  channels.sort((a, b) => a.number - b.number);
  return { channels, programs };
}

/** Where a video airs. */
export interface VideoUsage {
  channelId: string;
  channelNumber: number;
  channelName: string;
  programId: string;
  programTitle: string;
  videoTitle: string;
  live: boolean;
}

/** videoId → every (channel, program) that can air it. Programs no channel uses are ignored (they never air). */
export function collectVideoUsage(grade: GradeData): Map<string, VideoUsage[]> {
  const usage = new Map<string, VideoUsage[]>();
  for (const channel of grade.channels) {
    for (const programId of channel.programIds) {
      const program = grade.programs[programId];
      if (!program) continue;
      for (const episode of program.episodes) {
        const list = usage.get(episode.id) ?? [];
        if (list.some((u) => u.channelId === channel.id && u.programId === programId)) continue;
        list.push({
          channelId: channel.id,
          channelNumber: channel.number,
          channelName: textPt(channel.name),
          programId,
          programTitle: textPt(program.title),
          videoTitle: episode.title,
          live: episode.live,
        });
        usage.set(episode.id, list);
      }
    }
  }
  return usage;
}

/** Context added to a viewer report (names instead of bare ids). */
export interface ReportContext {
  channelNumber?: number;
  channelName?: string;
  programTitle?: string;
  videoTitle?: string;
}

export function reportContext(
  grade: GradeData,
  report: { channelId: string; programId?: string; videoId?: string },
): ReportContext | null {
  const channel = grade.channels.find((c) => c.id === report.channelId);
  if (!channel) return null;
  const program = report.programId ? grade.programs[report.programId] : undefined;
  const episode = report.videoId
    ? (program?.episodes ?? channel.programIds.flatMap((id) => grade.programs[id]?.episodes ?? [])).find(
        (e) => e.id === report.videoId,
      )
    : undefined;
  return {
    channelNumber: channel.number,
    channelName: textPt(channel.name),
    ...(program ? { programTitle: textPt(program.title) } : {}),
    ...(episode?.title ? { videoTitle: episode.title } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Revalidation issue
// ---------------------------------------------------------------------------------------------------------------

/** Reasons a scheduled video is a problem (the API verdicts plus "the 24/7 stream ended"). */
export type ProblemReason = UnavailableReason | 'live-ended';

export interface GradeProblem {
  videoId: string;
  reason: ProblemReason;
  usages: VideoUsage[];
}

export const GRADE_ISSUE_TITLE = 'Vídeos indisponíveis na grade';
export const GRADE_ISSUE_LABEL = 'grade';
export const GRADE_ISSUE_MARKER = '<!-- chiquinhatv:grade-revalidation -->';
const IDS_MARKER_RE = /<!-- chiquinhatv:ids ([A-Za-z0-9_,-]*)(?: truncated)? -->/;
const MAX_ROWS = 200;
/**
 * GitHub refuses issue bodies over 65,536 characters (422), and a body that is always too big would make every
 * weekly run fail while the breakage lasts. The body is kept under this budget (JS length counts UTF-16 units, at
 * least as many as GitHub's characters).
 */
export const MAX_BODY_CHARS = 60_000;
/** Ids kept in the hidden marker (about 12 characters each); ids beyond it simply count as new next week. */
export const MAX_MARKER_IDS = 1500;
/** Programs listed in the "left without any playable video" warning. */
const MAX_EMPTIED = 30;

export const REASON_LABELS: Record<ProblemReason, string> = {
  'not-found': 'Removido, privado ou inexistente',
  private: 'Privado',
  'not-processed': 'Upload não processado (falhou, rejeitado ou apagado)',
  'not-embeddable': 'O dono desativou a incorporação',
  'region-blocked': 'Bloqueado na região',
  'age-restricted': 'Com restrição de idade',
  upcoming: 'Agendado, ainda não estreou',
  'no-duration': 'Sem duração válida',
  'live-ended': 'A transmissão ao vivo acabou',
};

/** Problems among the checked videos, ordered by channel number, program and video id. */
export function findProblems(
  usage: Map<string, VideoUsage[]>,
  checks: Map<string, VideoCheck>,
): GradeProblem[] {
  const problems: GradeProblem[] = [];
  for (const [videoId, check] of checks) {
    const usages = usage.get(videoId) ?? [];
    if (!check.ok) problems.push({ videoId, reason: check.reason ?? 'not-found', usages });
    else if (usages.some((u) => u.live) && !check.live)
      problems.push({ videoId, reason: 'live-ended', usages });
  }
  const first = (p: GradeProblem) => p.usages[0];
  return problems.sort(
    (a, b) =>
      (first(a)?.channelNumber ?? Infinity) - (first(b)?.channelNumber ?? Infinity) ||
      (first(a)?.programId ?? '').localeCompare(first(b)?.programId ?? '') ||
      a.videoId.localeCompare(b.videoId),
  );
}

/** Programs left with no playable episode after removing the problems (the next `grade:build` will fail on them). */
export function emptiedPrograms(
  grade: GradeData,
  problems: GradeProblem[],
): { programId: string; title: string; channels: number[] }[] {
  const bad = new Set(problems.map((p) => p.videoId));
  const out: { programId: string; title: string; channels: number[] }[] = [];
  for (const [programId, program] of Object.entries(grade.programs)) {
    if (!program.episodes.length || program.episodes.some((e) => !bad.has(e.id))) continue;
    const channels = grade.channels.filter((c) => c.programIds.includes(programId)).map((c) => c.number);
    if (channels.length) out.push({ programId, title: textPt(program.title), channels });
  }
  return out;
}

export interface GradeIssueMeta {
  checkedAt: Date;
  /** Videos checked in this run. */
  checked: number;
  /** Videos in the grade. */
  total: number;
  region: string;
  /** YouTube quota units spent. */
  units: number;
}

/** Hidden list of the problem ids, so the next run can tell what is new (capped at `MAX_MARKER_IDS`). */
export function problemIdsMarker(problems: GradeProblem[]): string {
  const ids = problems.slice(0, MAX_MARKER_IDS).map((p) => p.videoId);
  return `<!-- chiquinhatv:ids ${ids.join(',')}${problems.length > ids.length ? ' truncated' : ''} -->`;
}

export function problemIdsFromBody(body: string | null | undefined): string[] {
  const match = IDS_MARKER_RE.exec(body ?? '');
  return match?.[1] ? match[1].split(',').filter((id) => VIDEO_ID_RE.test(id)) : [];
}

const plural = (n: number, one: string, many: string): string =>
  `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;
/** Inline code for ids (program ids come from the network too: anything unusual is escaped instead). */
const code = (id: string): string => (/^[A-Za-z0-9_-]+$/.test(id) ? `\`${id}\`` : mdInline(id, 64));

export function buildGradeIssueBody(
  grade: GradeData,
  problems: GradeProblem[],
  meta: GradeIssueMeta,
): string {
  const rows: string[] = [];
  for (const problem of problems) {
    const reason =
      problem.reason === 'region-blocked'
        ? `${REASON_LABELS[problem.reason]} (${meta.region})`
        : REASON_LABELS[problem.reason];
    const usages: (VideoUsage | null)[] = problem.usages.length ? problem.usages : [null];
    for (const u of usages) {
      const title = u?.videoTitle ? ` ${mdInline(u.videoTitle, 70)}` : '';
      rows.push(
        `| ${u ? `${u.channelNumber} · ${mdInline(u.channelName, 40)}` : '—'} ` +
          `| ${u ? `${mdInline(u.programTitle, 50)} (${code(u.programId)})` : '—'} ` +
          `| [\`${problem.videoId}\`](${youtubeWatchUrl(problem.videoId)})${title} ` +
          `| ${reason} |`,
      );
    }
  }
  const emptied = emptiedPrograms(grade, problems);
  const partial = meta.checked < meta.total;
  const channelList = (channels: number[]): string =>
    channels.length > 10 ? `${channels.slice(0, 10).join(', ')}…` : channels.join(', ');

  const head = [
    GRADE_ISSUE_MARKER,
    problemIdsMarker(problems),
    `A revalidação semanal encontrou **${plural(problems.length, 'vídeo', 'vídeos')}** com problema na grade publicada ` +
      `(região **${meta.region}**).`,
    '',
    ...(emptied.length
      ? [
          `> [!WARNING]`,
          `> ${emptied.length === 1 ? 'Este programa ficou' : 'Estes programas ficaram'} sem nenhum vídeo tocável. O próximo ` +
            '`npm run grade:build` vai falhar até ganharem novas fontes:',
          ...emptied
            .slice(0, MAX_EMPTIED)
            .map(
              (p) => `> - ${mdInline(p.title, 60)} (${code(p.programId)}, canal ${channelList(p.channels)})`,
            ),
          ...(emptied.length > MAX_EMPTIED
            ? [`> …e mais ${plural(emptied.length - MAX_EMPTIED, 'programa', 'programas')}.`]
            : []),
          '',
        ]
      : []),
    '| Canal | Programa | Vídeo | Motivo |',
    '| --- | --- | --- | --- |',
  ];
  const tail = [
    '',
    '**O que fazer**',
    '',
    '- O deploy semanal (`npm run grade:sync`) já tira da grade os vídeos indisponíveis; nada quebra para quem assiste.',
    '- Para tirar um vídeo de uma playlist de vez, coloque o ID em `exclude` do programa em `data/channels/`.',
    '- Se uma transmissão ao vivo acabou, troque o ID da fonte `live` pelo da transmissão nova.',
    '- Se um programa perdeu muitos vídeos, procure outra playlist oficial do mesmo criador.',
    '',
    `<sub>Verificado em ${formatUtc(meta.checkedAt)} · ${plural(meta.checked, 'vídeo checado', 'vídeos checados')}` +
      `${partial ? ` de ${meta.total.toLocaleString('pt-BR')} (a grade é revisada em partes, semana a semana)` : ''}` +
      ` · ${plural(meta.units, 'unidade', 'unidades')} da cota da YouTube Data API. ` +
      'Esta issue é atualizada pelo Worker toda segunda-feira e fechada sozinha quando tudo voltar ao normal.</sub>',
  ];

  // Rows fill what is left of the budget (and at most MAX_ROWS); the rest is summarized in one line.
  const size = (lines: string[]): number => lines.reduce((n, line) => n + line.length + 1, 0);
  let budget = MAX_BODY_CHARS - size(head) - size(tail) - 64;
  const shown: string[] = [];
  for (const row of rows.slice(0, MAX_ROWS)) {
    if (row.length + 1 > budget) break;
    budget -= row.length + 1;
    shown.push(row);
  }
  const more =
    rows.length > shown.length
      ? ['', `…e mais ${plural(rows.length - shown.length, 'linha', 'linhas')}.`]
      : [];
  return [...head, ...shown, ...more, ...tail].join('\n');
}

/** A comment for an existing issue, only when new problems appeared (comments notify watchers; edits do not). */
export function buildGradeUpdateComment(
  problems: GradeProblem[],
  previousIds: string[],
  checkedAt: Date,
): string | null {
  const before = new Set(previousIds);
  const now = new Set(problems.map((p) => p.videoId));
  const added = problems.filter((p) => !before.has(p.videoId));
  if (!added.length) return null;
  const resolved = previousIds.filter((id) => !now.has(id));
  const list = (ids: string[]) =>
    ids
      .slice(0, 20)
      .map((id) => `\`${id}\``)
      .join(', ') + (ids.length > 20 ? ', …' : '');
  return [
    `Revalidação de ${formatUtc(checkedAt)}: **${plural(added.length, 'vídeo novo', 'vídeos novos')}** com problema ` +
      `(${list(added.map((p) => p.videoId))}).`,
    ...(resolved.length ? [`Voltaram ao normal: ${list(resolved)}.`] : []),
    'A tabela da issue foi atualizada.',
  ].join('\n\n');
}

export function buildAllClearComment(checkedAt: Date, checked: number): string {
  return (
    `Revalidação de ${formatUtc(checkedAt)}: os ${checked.toLocaleString('pt-BR')} vídeos checados estão disponíveis. ` +
    'Fechando a issue; ela reabre como uma nova se algum vídeo sair do ar de novo.'
  );
}

/**
 * Which ids to check this run. Workers have a per-invocation subrequest budget, so very large grades are checked in
 * a window that rotates every week (`seed`); ids flagged last time (`priority`) are always re-checked first.
 */
export function selectBatch(
  ids: readonly string[],
  max: number,
  seed: number,
  priority: readonly string[] = [],
): string[] {
  if (ids.length <= max) return [...ids];
  const all = new Set(ids);
  const out = new Set(priority.filter((id) => all.has(id)).slice(0, max));
  const start = ((seed % ids.length) * max) % ids.length;
  for (let i = 0; out.size < max && i < ids.length; i++) out.add(ids[(start + i) % ids.length] as string);
  return [...out];
}

/** Week number since the epoch: rotates the batch window weekly. */
export const weekSeed = (date: Date): number => Math.floor(date.getTime() / (7 * 86_400_000));
