/**
 * Build-time configuration. Values come from Vite env variables (see .env.example and docs/SETUP.md).
 */
export const CONFIG = {
  /** Public repository (used by "report a problem" and the footer). */
  repoUrl: 'https://github.com/carlosmirandd/chiquinhatv',
  /** Cloudflare Worker base URL (playlist import + health). Empty = feature falls back to the in-browser probe. */
  workerUrl: (import.meta.env.VITE_WORKER_URL as string | undefined)?.replace(/\/$/, '') ?? '',
  /** Number range used by channels created by the viewer. */
  userChannelBase: 900,
  /** Default channel when nothing was tuned before. */
  defaultChannel: 'chiquinha-kids',
  /** Default channel in kids mode. */
  defaultKidsChannel: 'chiquinha-kids',
} as const;
