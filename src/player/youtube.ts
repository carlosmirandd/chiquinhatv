/**
 * Loader and minimal typings for the official YouTube IFrame Player API.
 * https://developers.google.com/youtube/iframe_api_reference
 */

export const PlayerState = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

/** Error codes of onError: 2 bad id, 5 HTML5 error, 100 removed/private, 101/150 embedding disabled, 153 missing referrer. */
export type YTErrorCode = 2 | 5 | 100 | 101 | 150 | 153;

/**
 * Documented player methods, plus one optional undocumented call (unloadModule) used only to keep captions hidden
 * when the viewer turned them off. Captions are turned on with the cc_load_policy / cc_lang_pref parameters.
 */
export interface YTPlayer {
  loadVideoById(opts: { videoId: string; startSeconds?: number; endSeconds?: number }): void;
  cueVideoById(opts: { videoId: string; startSeconds?: number }): void;
  loadPlaylist(opts: { list: string; listType?: 'playlist'; index?: number; startSeconds?: number }): void;
  cuePlaylist(opts: { list: string; listType?: 'playlist'; index?: number }): void;
  getPlaylist(): string[] | null;
  playVideo(): void;
  pauseVideo(): void;
  stopVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  setVolume(v: number): void;
  getVolume(): number;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  getVideoData(): { video_id: string; title: string; author: string; isLive?: boolean };
  getIframe(): HTMLIFrameElement;
  /** Not in the reference: only used, when present, to keep captions hidden while the viewer turned them off. */
  unloadModule?(module: string): void;
  /** Not in the reference either: the captions module's tracks and translation languages (src/player/captions.ts). */
  loadModule?(module: string): void;
  getOption?(module: string, option: string): unknown;
  setOption?(module: string, option: string, value: unknown): void;
  destroy(): void;
}

export interface YTPlayerOptions {
  width?: string | number;
  height?: string | number;
  videoId?: string;
  host?: string;
  playerVars?: Record<string, string | number>;
  events?: {
    onReady?: (e: { target: YTPlayer }) => void;
    onStateChange?: (e: { target: YTPlayer; data: number }) => void;
    onError?: (e: { target: YTPlayer; data: number }) => void;
    onAutoplayBlocked?: (e: { target: YTPlayer }) => void;
    /** A module (such as captions) loaded or unloaded: its options can be read now. */
    onApiChange?: (e: { target: YTPlayer }) => void;
  };
}

interface YTNamespace {
  Player: new (el: HTMLElement | string, opts: YTPlayerOptions) => YTPlayer;
  PlayerState: typeof PlayerState;
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let loading: Promise<YTNamespace> | null = null;

export function loadYouTubeApi(timeoutMs = 20_000): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (loading) return loading;
  loading = new Promise<YTNamespace>((resolve, reject) => {
    const timer = setTimeout(() => {
      loading = null;
      reject(new Error('YouTube API did not load'));
    }, timeoutMs);
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      clearTimeout(timer);
      if (window.YT) resolve(window.YT);
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.async = true;
    s.onerror = () => {
      clearTimeout(timer);
      loading = null;
      reject(new Error('YouTube API blocked'));
    };
    document.head.append(s);
  });
  return loading;
}

/** Privacy-enhanced embed host (no cookies until the viewer plays). */
export const YT_HOST = 'https://www.youtube-nocookie.com';

export function isEmbedError(code: number): boolean {
  return code === 100 || code === 101 || code === 150 || code === 2 || code === 153;
}

/** Extract a playlist id from a URL or a raw id. */
export function parsePlaylistId(input: string): string | null {
  const s = input.trim();
  const m = /[?&]list=([A-Za-z0-9_-]{10,})/.exec(s);
  if (m) return m[1] ?? null;
  return /^(PL|UU|OL|FL|RD|LL)[A-Za-z0-9_-]{8,}$/.test(s) ? s : null;
}

/** Extract an 11-char video id from any YouTube URL form or a raw id. */
export function parseVideoId(input: string): string | null {
  const s = input.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m =
    /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/))([A-Za-z0-9_-]{11})/.exec(
      s,
    );
  return m?.[1] ?? null;
}
