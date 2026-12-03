/**
 * App state: one small observable store, persisted (partially) to localStorage.
 * Nothing leaves the browser.
 *
 * Several windows of the app can be open at once (the installed PWA and a browser tab, say). Each one writes only
 * the keys it changed, merged into what is stored, so a window holding stale prefs never undoes another window's
 * changes; and the data meant to be shared (SHARED) follows the other windows' changes live ('storage' event).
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
  /** Caption track: 'auto', 'translate' or the language code of one of the video's tracks. */
  captionLang: string;
  /** Language captions are translated into, and the one 'auto' looks for first. */
  captionTranslateTo: string;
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
  /**
   * Letters, digits and "?" act as shortcuts (M mute, 0-9 channel number…). Can be turned off (WCAG 2.1.4); TV mode
   * keeps them on, since remotes send their number buttons as plain digits.
   */
  singleKeyShortcuts: boolean;
}

export interface KidsSettings {
  /** Daily screen-time budget in minutes, 0 = no limit. */
  dailyLimitMin: number;
  /** Ask for a tap before each new program (no continuous autoplay — ECA Digital friendly). */
  tapBetweenPrograms: boolean;
  /** Gentle on-screen cues 5 and 1 minutes before a program change and before bedtime. */
  transitionCues: boolean;
  /**
   * IANA zone of the kids routine (bedtime times and the screen-time day), taken from the device when a grown-up
   * saves the kids settings. Changing the device's zone afterwards does not move bedtime (src/ui/kids/kidsClock.ts).
   */
  timeZone?: string;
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
  'captionLang',
  'captionTranslateTo',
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
  'singleKeyShortcuts',
];

/**
 * Persisted keys taken live from the other open windows: what the viewer set up and expects everywhere. The rest
 * (channel tuned, sound, modes, guide filters and layout) belongs to each window; there the next load simply starts
 * from the window that changed it last.
 */
const SHARED: (keyof AppState)[] = [
  'lang',
  'theme',
  'favorites',
  'reminders',
  'bedtime',
  'kidsSettings',
  'consented',
  'singleKeyShortcuts',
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
  captionLang: 'auto',
  captionTranslateTo: 'pt',
  kids: false,
  kidsFromUrl: false,
  bedtime: {
    enabled: false,
    windDownAt: '19:30',
    offAt: '20:30',
    wakeAt: '07:00',
    channelId: 'cantigas-ninar',
  },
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
  singleKeyShortcuts: true,
};

type Listener<T> = (state: T, prev: T) => void;

export interface Store<T> {
  get(): T;
  set(patch: Partial<T> | ((s: T) => Partial<T>)): void;
  /** Called on every change. Returns an unsubscribe function. */
  subscribe(listener: Listener<T>): () => void;
  /** Called only when the selected value changes (compared with Object.is, arrays/objects by JSON). */
  select<V>(
    selector: (s: T) => V,
    listener: (value: V, prev: V) => void,
    opts?: { immediate?: boolean },
  ): () => void;
}

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'object' && typeof b === 'object' && a && b)
    return JSON.stringify(a) === JSON.stringify(b);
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
      if (
        Object.keys(p).every((k) =>
          same((state as Record<string, unknown>)[k], (next as Record<string, unknown>)[k]),
        )
      )
        return;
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

/** The stored prefs object as is ({} when missing or unreadable). */
function readStored(): Record<string, unknown> {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as unknown;
    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The persisted keys of a stored prefs object, nested settings completed with their defaults. */
function pickPersisted(data: Record<string, unknown>): Partial<AppState> {
  const out: Partial<AppState> = {};
  for (const k of PERSISTED) if (k in data) (out as Record<string, unknown>)[k] = data[k];
  if (out.bedtime) out.bedtime = { ...DEFAULT_STATE.bedtime, ...out.bedtime };
  if (out.kidsSettings) out.kidsSettings = { ...DEFAULT_STATE.kidsSettings, ...out.kidsSettings };
  return out;
}

const SAVE_DELAY = 150;

/**
 * Set once the app's data was erased ("Apagar meus dados", here or in another open window): from then on this window
 * writes nothing to localStorage (preferences or module data), so its in-memory copy cannot bring the erased data
 * back before it reloads. A fresh page starts with it off.
 */
let stopped = false;

export function stopPersistence(): void {
  stopped = true;
}

export function persistenceStopped(): boolean {
  return stopped;
}

export function createAppStore(): Store<AppState> {
  const saved = pickPersisted(readStored());
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const initial: AppState = {
    ...DEFAULT_STATE,
    lang: defaultLang(),
    ...saved,
    guideDay: 0,
    hadGesture: false,
  };
  const store = createStore<AppState>(initial, () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_DELAY);
  });

  // Per key, the value this window last read from or wrote to storage. A key is written only when this window has
  // changed it since, so the stale copies of other keys stay out of the write.
  const known: Record<string, unknown> = {};
  for (const k of PERSISTED) known[k] = store.get()[k];

  function save(): void {
    if (stopped) return;
    const state = store.get() as unknown as Record<string, unknown>;
    const changed = PERSISTED.filter((k) => !same(state[k], known[k]));
    if (!changed.length) return;
    try {
      const out = readStored();
      for (const k of changed) out[k] = state[k];
      localStorage.setItem(STORAGE_KEY, JSON.stringify(out));
      for (const k of changed) known[k] = state[k];
    } catch {}
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (e: Pick<StorageEvent, 'key' | 'newValue'>) => {
      // Erased (e.g. "Apagar meus dados" in another window, which reloads it): nothing to take.
      if (e.key !== STORAGE_KEY || e.newValue === null) return;
      let remote: Partial<AppState>;
      try {
        const data = JSON.parse(e.newValue) as unknown;
        if (!data || typeof data !== 'object' || Array.isArray(data)) return;
        remote = pickPersisted(data as Record<string, unknown>);
      } catch {
        return;
      }
      const state = store.get() as unknown as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      for (const k of SHARED) {
        if (!(k in remote)) continue;
        // A change of this window not saved yet wins: it is written in a moment.
        if (!same(state[k], known[k])) continue;
        const value = (remote as Record<string, unknown>)[k];
        known[k] = value;
        if (!same(state[k], value)) patch[k] = value;
      }
      if (Object.keys(patch).length) store.set(patch as Partial<AppState>);
    });
  }
  return store;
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
    if (stopped) return;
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
