/**
 * Update offers of the service worker, against a fake ServiceWorkerContainer (no DOM library).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from './app/context';
import { t } from './i18n';
import { registerPwa } from './pwa';
import { toast } from './ui/overlay';

vi.mock('./ui/overlay', () => ({ toast: vi.fn() }));

class FakeWorker extends EventTarget {
  state: ServiceWorkerState = 'installing';
  messages: unknown[] = [];
  postMessage(message: unknown): void {
    this.messages.push(message);
  }
  install(registration: FakeRegistration): void {
    this.state = 'installed';
    if (registration.installing === this) registration.installing = null;
    registration.waiting = this;
    this.dispatchEvent(new Event('statechange'));
  }
}

class FakeRegistration extends EventTarget {
  installing: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
  updates = 0;
  async update(): Promise<void> {
    this.updates++;
  }
}

let registration: FakeRegistration;
let docListeners: Map<string, () => void>;
let hidden = false;

const updateToasts = () => vi.mocked(toast).mock.calls.filter(([message]) => message === t('pwa.update'));

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(toast).mockClear();
  vi.stubEnv('PROD', true);
  registration = new FakeRegistration();
  docListeners = new Map();
  hidden = false;
  vi.stubGlobal('location', { href: 'https://tv.example.test/' });
  vi.stubGlobal('history', { state: null, replaceState: () => undefined });
  vi.stubGlobal('window', { isSecureContext: true, addEventListener: () => undefined });
  vi.stubGlobal('document', {
    readyState: 'complete',
    get hidden() {
      return hidden;
    },
    addEventListener: (type: string, fn: () => void) => void docListeners.set(type, fn),
  });
  vi.stubGlobal('navigator', {
    serviceWorker: {
      // An earlier version controls the page: a new worker is an update.
      controller: {},
      register: async () => registration,
      addEventListener: () => undefined,
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function start(): Promise<void> {
  registerPwa({ bus: { emit: () => undefined } } as unknown as AppContext);
  await vi.advanceTimersByTimeAsync(0);
}

describe('registerPwa update offers', () => {
  it('offers a version that was already installing when the page registered the worker', async () => {
    const next = new FakeWorker();
    registration.installing = next;
    await start();
    expect(updateToasts()).toHaveLength(0);
    next.install(registration);
    expect(updateToasts()).toHaveLength(1);
  });

  it('offers a version found later (updatefound), as before', async () => {
    await start();
    const next = new FakeWorker();
    registration.installing = next;
    registration.dispatchEvent(new Event('updatefound'));
    next.install(registration);
    expect(updateToasts()).toHaveLength(1);
  });

  it('offers a waiting version again at the next check when its toast went unnoticed', async () => {
    registration.waiting = Object.assign(new FakeWorker(), { state: 'installed' as ServiceWorkerState });
    await start();
    expect(updateToasts()).toHaveLength(1);

    // The periodic check (always-on TVs) finds nothing new to download but the same version still waiting.
    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
    expect(registration.updates).toBeGreaterThan(0);
    expect(updateToasts()).toHaveLength(2);

    // Coming back to the tab after the minimum gap offers it again too.
    await vi.advanceTimersByTimeAsync(31 * 60 * 1000);
    docListeners.get('visibilitychange')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(updateToasts()).toHaveLength(3);
  });

  it('does not stack a second toast for the same version while the first is still showing', async () => {
    const next = new FakeWorker();
    registration.installing = next;
    await start();
    next.install(registration);
    next.dispatchEvent(new Event('statechange'));
    expect(updateToasts()).toHaveLength(1);
  });

  it('stays quiet on the very first install (no version controls the page yet)', async () => {
    (navigator.serviceWorker as { controller: unknown }).controller = null;
    const first = new FakeWorker();
    registration.installing = first;
    await start();
    first.install(registration);
    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
    expect(updateToasts()).toHaveLength(0);
  });
});
