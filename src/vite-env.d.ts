/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_WORKER_URL?: string;
  /** '1' keeps the `?t=` demo clock in a production build (a demo deploy); see src/app/context.ts. */
  readonly VITE_DEMO_CLOCK?: string;
}
