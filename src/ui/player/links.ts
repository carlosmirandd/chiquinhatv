/**
 * Pure helpers of the player module (no DOM, unit-tested in Node):
 * - every outbound URL the player area builds (YouTube watch links, thumbnails, share links, GitHub issues, docs);
 * - the small amount of math the "now" panel shows (live position, airing progress, time left, countdowns).
 *
 * Everything that ends up in an `href` goes through here, so untrusted values from the viewer's own channels
 * or from share links can never become `javascript:` links or break out of a query string.
 */
import { formatDuration } from '../../core/time';
import type { LiveSlot } from '../../types';

export const YT_TERMS_URL = 'https://www.youtube.com/t/terms';
export const GOOGLE_PRIVACY_URL = 'https://policies.google.com/privacy';

/** Only absolute http(s) URLs may become links. Anything else (javascript:, data:, relative junk) → null. */
export function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * "Assistir no YouTube": the video at the given second (`&t=<floor(seconds)>s`), so the viewer gets the full
 * player with every control at the point the TV is showing. Live streams have no position: pass `null`.
 */
export function youtubeWatchUrl(videoId: string, seconds?: number | null): string {
  const url = new URL('https://www.youtube.com/watch');
  url.searchParams.set('v', videoId);
  if (typeof seconds === 'number' && Number.isFinite(seconds))
    url.searchParams.set('t', `${Math.max(0, Math.floor(seconds))}s`);
  return url.href;
}

/** Static 16:9 thumbnail (the only kind of preview allowed besides the one player). */
export function youtubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`;
}

/** Link that opens the app on a channel: the current page without its query/hash, plus `?canal=<number>`. */
export function channelShareUrl(href: string, channelNumber: number): string {
  const url = new URL(href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('canal', String(channelNumber));
  return url.href;
}

/** A file of the repository rendered by GitHub (e.g. docs/SETUP.md). */
export function repoFileUrl(repoUrl: string, path: string, branch = 'main'): string {
  return `${repoUrl.replace(/\/+$/, '')}/blob/${branch}/${path.replace(/^\/+/, '')}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Live position & progress

export type LivePositionInput = Pick<LiveSlot, 'episodeStart' | 'playFrom' | 'offset' | 'replaced'>;

/**
 * Second of the video that is "on air" at `now` (same formula as the engine): elapsed time inside the episode,
 * or, for a stand-in replacing a broken video, its own start point plus the elapsed time.
 */
export function livePosition(slot: LivePositionInput, now: number): number {
  const elapsed = (now - slot.episodeStart) / 1000;
  return Math.max(0, slot.replaced ? slot.playFrom + (elapsed - slot.offset) : elapsed);
}

/** 0…1 share of [start, end) that has passed at `now`. */
export function progressRatio(start: number, end: number, now: number): number {
  if (!(end > start)) return 0;
  return Math.min(1, Math.max(0, (now - start) / (end - start)));
}

export interface Remaining {
  hours: number;
  minutes: number;
  /** Less than one minute left (shown as "under a minute" instead of "0 min"). */
  underAMinute: boolean;
}

/** Time left until `end`, rounded up to the minute like a TV guide does ("faltam 18 min" at 17:30 left). */
export function remainingTime(end: number, now: number): Remaining {
  const ms = Math.max(0, end - now);
  if (ms < 60_000) return { hours: 0, minutes: 0, underAMinute: true };
  const total = Math.ceil(ms / 60_000);
  return { hours: Math.floor(total / 60), minutes: total % 60, underAMinute: false };
}

/** Whole minutes left until `at`, rounded up, never negative. */
export function minutesUntil(at: number, now: number): number {
  return Math.max(0, Math.ceil((at - now) / 60_000));
}

/** "0:42" / "12:05" / "1:02:03" countdown until `at` (rounded up to the second). */
export function countdown(at: number, now: number): string {
  return formatDuration(Math.max(0, Math.ceil((at - now) / 1000)));
}

// ---------------------------------------------------------------------------------------------------------------
// Problem reports (GitHub issue URL + Worker POST /report)

export type ReportKind = 'broken' | 'wrong-time' | 'inappropriate' | 'other';
export const REPORT_KINDS: readonly ReportKind[] = ['broken', 'wrong-time', 'inappropriate', 'other'];
/** Longest note accepted (the Worker enforces its own limit too). */
export const REPORT_NOTE_MAX = 500;

/** What was on air when the viewer pressed "report a problem". */
export interface ReportSnapshot {
  channelId: string;
  channelNumber: number;
  channelName: string;
  programId?: string;
  programTitle?: string;
  videoId?: string;
  videoTitle?: string;
  /** Second of the video on air (omitted for live streams). */
  videoSeconds?: number | null;
  /** Epoch ms (corrected clock). */
  at: number;
  /** The same instant formatted for humans in the viewer's timezone, e.g. "03/12/2026 19:10 (America/Sao_Paulo)". */
  localTime?: string;
}

/** Labels for the issue text, in the viewer's language (keeps this module free of i18n). */
export interface ReportLabels {
  title: string;
  kind: string;
  kindValue: string;
  channel: string;
  program: string;
  video: string;
  time: string;
  note: string;
}

export function cleanNote(note: string | undefined): string {
  return (note ?? '').replace(/\r\n?/g, '\n').trim().slice(0, REPORT_NOTE_MAX);
}

/** Prefilled "new issue" page of the repository. Nothing personal is included: only what was on air. */
export function githubIssueUrl(
  repoUrl: string,
  snap: ReportSnapshot,
  note: string | undefined,
  labels: ReportLabels,
): string {
  const lines = [
    `**${labels.kind}:** ${labels.kindValue}`,
    `**${labels.channel}:** ${snap.channelNumber} · ${snap.channelName} (\`${snap.channelId}\`)`,
  ];
  if (snap.programId)
    lines.push(`**${labels.program}:** ${snap.programTitle ?? snap.programId} (\`${snap.programId}\`)`);
  if (snap.videoId) {
    const link = youtubeWatchUrl(snap.videoId, snap.videoSeconds ?? null);
    lines.push(`**${labels.video}:** ${snap.videoTitle ? `${snap.videoTitle} — ` : ''}${link}`);
  }
  lines.push(
    `**${labels.time}:** ${new Date(snap.at).toISOString()}${snap.localTime ? ` · ${snap.localTime}` : ''}`,
  );
  const text = cleanNote(note);
  if (text) lines.push('', `**${labels.note}:**`, '', text);

  const url = new URL(`${repoUrl.replace(/\/+$/, '')}/issues/new`);
  url.searchParams.set('title', labels.title);
  url.searchParams.set('body', `${lines.join('\n')}\n`);
  return url.href;
}

/** Body of `POST /report` (see the Worker contract). Optional fields are left out when empty. */
export interface ReportPayload {
  channelId: string;
  programId?: string;
  videoId?: string;
  kind: ReportKind;
  note?: string;
}

export function reportPayload(snap: ReportSnapshot, kind: ReportKind, note?: string): ReportPayload {
  const out: ReportPayload = { channelId: snap.channelId, kind };
  if (snap.programId) out.programId = snap.programId;
  if (snap.videoId) out.videoId = snap.videoId;
  const text = cleanNote(note);
  if (text) out.note = text;
  return out;
}
