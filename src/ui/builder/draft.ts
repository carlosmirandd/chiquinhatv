/**
 * The editable state of the channel wizard ("draft") and the operations on it. DOM-free, so it is unit-tested.
 * Operations mutate the draft in place (the wizard owns exactly one draft and re-renders after each change).
 */
import {
  cleanText,
  DEFAULT_COLOR,
  DEFAULT_EMOJI,
  LIMITS,
  normalizeChannel,
  PERIODS,
  sourceKey,
  type ChannelLang,
  type PeriodKey,
  type ProgramSlot,
  type ScheduleMode,
  type SourceKey,
  type UserChannel,
  type UserSource,
  type UserVideo,
} from '../../data/userChannels';

export interface Draft {
  /** null while creating a new channel. */
  id: string | null;
  number: number | null;
  createdAt: number | null;
  name: string;
  description: string;
  emoji: string;
  color: string;
  lang: ChannelLang;
  mode: ScheduleMode;
  sources: UserSource[];
  /** In airing order. */
  videos: UserVideo[];
  /** Program names typed by the viewer, per slot ('' = default). */
  titles: Record<ProgramSlot, string>;
  /** Sources ticked for each period (periods mode). */
  periods: Record<PeriodKey, SourceKey[]>;
}

function emptyTitles(): Record<ProgramSlot, string> {
  return { all: '', night: '', morning: '', afternoon: '', evening: '' };
}

function emptyPeriods(): Record<PeriodKey, SourceKey[]> {
  return { night: [], morning: [], afternoon: [], evening: [] };
}

export function newDraft(lang: ChannelLang): Draft {
  return {
    id: null,
    number: null,
    createdAt: null,
    name: '',
    description: '',
    emoji: DEFAULT_EMOJI,
    color: DEFAULT_COLOR,
    lang,
    mode: 'loop',
    sources: [],
    videos: [],
    titles: emptyTitles(),
    periods: emptyPeriods(),
  };
}

export function draftFromChannel(ch: UserChannel): Draft {
  const copy = structuredClone(ch);
  const titles = emptyTitles();
  const periods = emptyPeriods();
  for (const p of copy.programs) {
    titles[p.slot] = p.title;
    if (p.slot !== 'all') periods[p.slot] = [...p.sources];
  }
  return {
    id: copy.id,
    number: copy.number,
    createdAt: copy.createdAt,
    name: copy.name,
    description: copy.description ?? '',
    emoji: copy.emoji,
    color: copy.color,
    lang: copy.lang,
    mode: copy.mode,
    sources: copy.sources,
    videos: copy.videos,
    titles,
    periods,
  };
}

/** Serialized form used to detect unsaved changes. */
export function draftSnapshot(d: Draft): string {
  return JSON.stringify(d);
}

/** Build the channel to store (text cleaned, data normalized). */
export function draftToChannel(d: Draft, init: { id: string; number: number; timezone: string; now: number }): UserChannel {
  const description = cleanText(d.description, LIMITS.description);
  return normalizeChannel({
    id: init.id,
    number: init.number,
    name: cleanText(d.name, LIMITS.name),
    ...(description ? { description } : {}),
    emoji: d.emoji,
    color: d.color,
    lang: d.lang,
    timezone: init.timezone,
    mode: d.mode,
    sources: structuredClone(d.sources),
    videos: structuredClone(d.videos),
    programs: (['all', ...PERIODS.map((p) => p.key)] as ProgramSlot[]).map((slot) => ({
      slot,
      title: cleanText(d.titles[slot], LIMITS.programTitle),
      sources: slot === 'all' ? [] : [...d.periods[slot]],
    })),
    createdAt: d.createdAt ?? init.now,
    updatedAt: init.now,
  });
}

export interface AddResult {
  added: number;
  /** Already in the list. */
  duplicates: number;
  /** Left out because the channel is full. */
  overLimit: number;
}

/**
 * Append the videos of one source (a pasted link). Videos already in the list are skipped. A new source is ticked
 * in every period, so switching to "by period" starts from "everything everywhere".
 */
export function addVideos(d: Draft, source: UserSource, videos: readonly UserVideo[]): AddResult {
  const key = sourceKey(source.type, source.id);
  const have = new Set(d.videos.map((v) => v.id));
  const result: AddResult = { added: 0, duplicates: 0, overLimit: 0 };
  const fresh: UserVideo[] = [];
  for (const v of videos) {
    if (have.has(v.id)) {
      result.duplicates++;
      continue;
    }
    if (d.videos.length + fresh.length >= LIMITS.videos) {
      result.overLimit++;
      continue;
    }
    have.add(v.id);
    fresh.push({ ...v, src: key });
  }
  if (!fresh.length) return result;

  const existing = d.sources.find((s) => sourceKey(s.type, s.id) === key);
  if (existing) {
    if (source.title && !existing.title) Object.assign(existing, { title: source.title, fetchedAt: source.fetchedAt });
  } else {
    d.sources.push({ ...source });
    for (const p of PERIODS) d.periods[p.key].push(key);
  }
  d.videos.push(...fresh);
  result.added = fresh.length;
  return result;
}

/** Move a video in the airing order. Returns false when nothing moved. */
export function moveVideo(d: Draft, from: number, to: number): boolean {
  const target = Math.max(0, Math.min(d.videos.length - 1, to));
  if (from === target || from < 0 || from >= d.videos.length) return false;
  const [item] = d.videos.splice(from, 1);
  if (!item) return false;
  d.videos.splice(target, 0, item);
  return true;
}

/** Remove a video; its source goes away too when no other video comes from it. */
export function removeVideoAt(d: Draft, index: number): UserVideo | undefined {
  const [removed] = d.videos.splice(index, 1);
  if (!removed) return undefined;
  if (!d.videos.some((v) => v.src === removed.src)) {
    d.sources = d.sources.filter((s) => sourceKey(s.type, s.id) !== removed.src);
    for (const p of PERIODS) d.periods[p.key] = d.periods[p.key].filter((k) => k !== removed.src);
  }
  return removed;
}

/** Tick/untick a source for a period. */
export function setPeriodSource(d: Draft, period: PeriodKey, key: SourceKey, on: boolean): void {
  const list = d.periods[period].filter((k) => k !== key);
  if (on) {
    // Keep the list in the order of the sources, so the result is stable.
    list.push(key);
    const order = new Map(d.sources.map((s, i) => [sourceKey(s.type, s.id), i]));
    list.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  }
  d.periods[period] = list;
}

/** Number of videos coming from a source. */
export function videosOfSource(d: Draft, key: SourceKey): number {
  return d.videos.reduce((n, v) => n + (v.src === key ? 1 : 0), 0);
}

export type IdentityError = 'required' | null;

export function identityError(d: Draft): IdentityError {
  return cleanText(d.name, LIMITS.name) ? null : 'required';
}
