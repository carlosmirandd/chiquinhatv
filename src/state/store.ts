/**
 * App state: one small observable store, persisted (partially) to localStorage.
 * Nothing leaves the browser.
 */
import type { CategoryId, Lang } from '../types';

export type ThemePref = 'auto' | 'light' | 'dark';
export type CategoryFilter = CategoryId | 'all' | 'favorites';

export interface BedtimeSettings {
  enabled: boolean;
  /** From this time the kids channel switches to the bedtime channel (lullabies). "HH:MM", viewer's local time. */
  windDownAt: string;
  /** From this time the TV "turns off" (sleep screen). */
  offAt: string;
  /** The TV comes back on at this time. */
  wakeAt: string;
  /** Channel used during wind-down (a channel tagged "bedtime"). */
  channelId: string;
}

export interface AppState {
  lang: Lang;
  theme: ThemePref;
  /** Channel currently tuned. */
  channelId: string | null;
  /** Previous channel (for the "last channel" key). */
  previousChannelId: string | null;
  favorites: string[];
  muted: boolean;
  /** 0-100 */
  volume: number;
  captions: boolean;
  /** Kids mode: only kids channels, locked behind a parental challenge. */
  kids: boolean;
  /** True while the kids mode was entered through the URL (?modo=kids) — the URL keeps it locked. */
  kidsFromUrl: boolean;
  bedtime: BedtimeSettings;
  /** Guide filters. */
  category: CategoryFilter;
  langFilter: 'all' | Lang;
  calmOnly: boolean;
  /** Guide day offset: 0 = today. */
  guideDay: number;
  /** 10-foot UI for TVs and remote controls. */
  tvMode: boolean;
  /** Program reminders: key `${channelId}|${start}`. */
  reminders: string[];
  /** The user has interacted at least once (browsers allow sound only after a gesture). */
  hadGesture: boolean;
  /** Accepted the privacy policy + YouTube Terms (required before the player loads). */
  consented: boolean;
  /** Sleep timer: epoch ms when the TV turns off, or null. */
  sleepAt: number | null;
  /** Parent-only settings of the kids mode. */
  kidsSettings: KidsSettings;
  /** Last channels watched (most recent first, max 9). */
  recent: string[];
  /** Guide layout: grid (timeline) or list ("on now"). 'auto' picks list on narrow screens. */
  guideView: 'auto' | 'grid' | 'list';
  /**
   * "Meu fuso": zone of the guide's time labels — the channels' own ('channel', Horário de Brasília) or the device's.
   * Day tabs and the live position always follow the channel zone; only the labels change.
   */
  guideTimeZone: 'channel' | 'device';
}

export interface KidsSettings {
  /** Daily screen-time budget in minutes, 0 = no limit. */
  dailyLimitMin: number;
  /** Ask for a tap before each new program (no continuous autoplay — ECA Digital friendly). */
  tapBetweenPrograms: boolean;
  /** Gentle on-screen cues 5 and 1 minutes before a program change and before bedtime. */
  transitionCues: boolean;
}

const STORAGE_KEY = 'chiquinhatv:prefs:v1';

/** Keys saved between visits. */
const PERSISTED: (keyof AppState)[] = [
  'lang',
  'theme',
  'channelId',
  'previousChannelId',
  'favorites',
  'muted',
  'volume',
  'captions',
  'kids',
  'bedtime',
  'category',
  'langFilter',
  'calmOnly',
  'tvMode',
  'reminders',
  'consented',
  'kidsSettings',
  'recent',
  'guideView',
  'guideTimeZone',
];

export function defaultLang(): Lang {
  const langs = typeof navigator !== 'undefined' ? navigator.languages || [navigator.language] : [];
  return langs.some((l) => l?.toLowerCase().startsWith('pt')) || !langs.length ? 'pt' : 'en';
}

export const DEFAULT_STATE: AppState = {
  lang: 'pt',
  theme: 'auto',
  channelId: null,
  previousChannelId: null,
  favorites: [],
  muted: true,
  volume: 70,
  captions: false,
  kids: false,
  kidsFromUrl: false,
  bedtime: { enabled: false, windDownAt: '19:30', offAt: '20:30', wakeAt: '07:00', channelId: 'cantigas-ninar' },
  category: 'all',
  langFilter: 'all',
  calmOnly: false,
  guideDay: 0,
  tvMode: false,
  reminders: [],
  hadGesture: false,
  consented: false,
  sleepAt: null,
  kidsSettings: { dailyLimitMin: 0, tapBetweenPrograms: false, transitionCues: true },
  recent: [],
  guideView: 'auto',
  guideTimeZone: 'channel',
};

type Listener<T> = (state: T, prev: T) => void;

export interface Store<T> {
  get(): T;
  set(patch: Partial<T> | ((s: T) => Partial<T>)): void;
  /** Called on every change. Returns an unsubscribe function. */
  subscribe(listener: Listener<T>): () => void;
  /** Called only when the selected value changes (compared with Object.is, arrays/objects by JSON). */
  select<V>(selector: (s: T) => V, listener: (value: V, prev: V) => void, opts?: { immediate?: boolean }): () => void;
}

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'object' && typeof b === 'object' && a && b) return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

export function createStore<T extends object>(initial: T, onChange?: (s: T) => void): Store<T> {
  let state = initial;
  const listeners = new Set<Listener<T>>();
  return {
    get: () => state,
    set(patch) {
      const p = typeof patch === 'function' ? patch(state) : patch;
      const next = { ...state, ...p };
      if (Object.keys(p).every((k) => same((state as Record<string, unknown>)[k], (next as Record<string, unknown>)[k]))) return;
      const prev = state;
      state = next;
      onChange?.(state);
      for (const l of [...listeners]) l(state, prev);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    select(selector, listener, opts) {
      let current = selector(state);
      if (opts?.immediate) listener(current, current);
      const l: Listener<T> = (s) => {
        const v = selector(s);
        if (same(v, current)) return;
        const prev = current;
        current = v;
        listener(v, prev);
      };
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

function loadPersisted(): Partial<AppState> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const data = JSON.parse(raw) as Partial<AppState>;
    const out: Partial<AppState> = {};
    for (const k of PERSISTED) if (k in data) (out as Record<string, unknown>)[k] = data[k];
    if (out.bedtime) out.bedtime = { ...DEFAULT_STATE.bedtime, ...out.bedtime };
    if (out.kidsSettings) out.kidsSettings = { ...DEFAULT_STATE.kidsSettings, ...out.kidsSettings };
    return out;
  } catch {
    return {};
  }
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function persist(state: AppState): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const out: Partial<AppState> = {};
      for (const k of PERSISTED) (out as Record<string, unknown>)[k] = state[k];
      localStorage.setItem(STORAGE_KEY, JSON.stringify(out));
    } catch {}
  }, 150);
}

export function createAppStore(): Store<AppState> {
  const saved = loadPersisted();
  return createStore<AppState>({ ...DEFAULT_STATE, lang: defaultLang(), ...saved, guideDay: 0, hadGesture: false }, persist);
}

/** Small helper for modules that keep their own localStorage data. */
export const storage = {
  read<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  },
  write(key: string, value: unknown): void {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {}
  },
};
