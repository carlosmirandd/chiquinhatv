/**
 * Shared domain types. `public/grade.json` (built from `data/` by `scripts/build-grade.ts`) follows `Grade`.
 */

export type Lang = 'pt' | 'en';

/** Text available in both interface languages. */
export interface L10n {
  pt: string;
  en: string;
}

/** Either a plain string (same in every language) or a localized pair. */
export type Text = string | L10n;

export type CategoryId = 'kids' | 'tech' | 'science' | 'music' | 'mine';

export interface Category {
  id: CategoryId;
  label: L10n;
  /** Short emoji used as an icon in chips. */
  emoji: string;
  /** Accent color (hex) for the category. */
  color: string;
}

export interface Episode {
  /** YouTube video id (11 chars). */
  id: string;
  title: string;
  /** Length in seconds. For live streams this is ignored. */
  duration: number;
  /** A 24/7 live stream: it fills the whole airing and is never seeked. */
  live?: boolean;
}

export interface ProgramSource {
  type: 'playlist' | 'video' | 'live';
  id: string;
}

export interface Program {
  id: string;
  title: Text;
  description?: Text;
  /** Official YouTube channel that owns the content (credited in the UI). */
  creator?: string;
  creatorUrl?: string;
  /** Pastel color used for the program cell in the guide. */
  color?: string;
  episodes: Episode[];
  /** Where the episodes come from (used by `npm run grade:sync` and by the revalidation cron). */
  sources?: ProgramSource[];
}

export type DayKey = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';
export type DaySpec = 'daily' | 'weekdays' | 'weekend' | DayKey[];

export interface Block {
  days: DaySpec;
  /** Wall-clock time in the channel's timezone, "HH:MM". */
  start: string;
  /** "HH:MM", "24:00" allowed. Blocks never cross midnight. */
  end: string;
  program: string;
}

export type ChannelTag = 'kids' | 'calm' | 'tea' | 'bedtime' | 'live';

export interface Channel {
  id: string;
  /** Number shown on the guide and typed with the remote (e.g. 101). */
  number: number;
  name: Text;
  description?: Text;
  lang: Lang | 'multi';
  category: CategoryId;
  /** IANA timezone in which the schedule is defined (e.g. "America/Sao_Paulo"). */
  timezone: string;
  tags?: ChannelTag[];
  schedule: Block[];
  /** Program that fills any gap in the schedule. */
  fallback: string;
  /** Created by the viewer (stored in localStorage, shareable by link). */
  user?: boolean;
}

export interface Grade {
  version: 1;
  generatedAt: string;
  categories: Category[];
  programs: Record<string, Program>;
  channels: Channel[];
}

/** One program occupying a time range on a channel (what the guide draws). */
export interface Airing {
  channelId: string;
  programId: string;
  program: Program;
  /** Epoch ms. */
  start: number;
  /** Epoch ms (exclusive). */
  end: number;
  /** Local date (YYYY-MM-DD in the channel timezone) the airing belongs to. */
  dateKey: string;
  /** Index of the airing within its day; used to rotate the episode order. */
  index: number;
}

/** What is on air on a channel at a given instant, down to the second. */
export interface LiveSlot {
  channel: Channel;
  airing: Airing;
  /** The video to play now (the scheduled one, or its deterministic stand-in if that one is broken). */
  episode: Episode;
  /**
   * The scheduled episode when `episode` is a stand-in for a broken video. Stand-ins play back to back over the
   * broken episode's time, so `episodeStart`/`episodeEnd` are then those of the stand-in now playing.
   */
  replaced?: Episode;
  /**
   * The scheduled episode is broken on this device and no other video of the channel can stand in for it. The slot
   * still describes the airing (for the guide), but `episode` must not be loaded.
   */
  unplayable?: boolean;
  /** Second of `episode` to start from (equals `offset` unless it is a stand-in). */
  playFrom: number;
  /** Epoch ms when this episode started (or starts) inside the airing. */
  episodeStart: number;
  /** Epoch ms when this episode ends (capped at the airing end). */
  episodeEnd: number;
  /** Seconds elapsed inside the episode at the requested instant. */
  offset: number;
  /** The episode that follows inside the same airing, if any. */
  nextEpisode: { episode: Episode; start: number } | null;
  /** The airing that follows this one. */
  nextAiring: Airing | null;
}
