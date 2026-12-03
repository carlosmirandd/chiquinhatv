/**
 * Progressive Web App glue:
 * - registers public/sw.js (production builds on secure origins only; never in `vite dev`);
 * - offers new versions with a toast ("Nova versão disponível" → "Atualizar") instead of swapping code under the
 *   viewer's feet: the waiting worker is activated only when they agree, then the page reloads once;
 * - turns `beforeinstallprompt` into the bus event `pwa:installable` ({install} or null), rendered by the header and
 *   the settings sheet as an "Instalar app" button;
 * - tells the viewer when the connection drops or comes back.
 */
import { appRoot, appUrl } from './app/paths';
import type { AppContext } from './app/context';
import { registerStrings, t } from './i18n';
import { toast } from './ui/overlay';

registerStrings({
  pt: {
    'pwa.update': 'Nova versão disponível',
    'pwa.updateAction': 'Atualizar',
    'pwa.installed': 'ChiquinhaTV instalada! O ícone já está na sua tela inicial.',
    'pwa.offline': 'Sem internet. A TV volta sozinha quando a conexão voltar.',
    'pwa.online': 'Conectado de novo.',
  },
  en: {
    'pwa.update': 'New version available',
    'pwa.updateAction': 'Update',
    'pwa.installed': 'ChiquinhaTV installed! You will find it on your home screen.',
    'pwa.offline': 'You are offline. The TV comes back by itself when the connection does.',
    'pwa.online': 'Back online.',
  },
});

/** Chromium's install prompt event (not in lib.dom yet). */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

/** Look for a new version at most this often when the tab comes back, and every few hours on always-on TVs. */
const UPDATE_CHECK_MIN_GAP = 30 * 60 * 1000;
const UPDATE_CHECK_INTERVAL = 3 * 60 * 60 * 1000;
/** The update toast stays long enough to be noticed from the couch. */
const UPDATE_TOAST_MS = 20_000;

export function registerPwa(ctx: AppContext): void {
  stripLaunchParam();
  listenInstallPrompt(ctx);
  listenConnectivity();

  if (!import.meta.env.PROD || !window.isSecureContext || !('serviceWorker' in navigator)) return;
  // After `load`, so registration and precaching never compete with the first paint or the player.
  if (document.readyState === 'complete') void registerWorker();
  else window.addEventListener('load', () => void registerWorker(), { once: true });
}

/** The manifest launches with `?fonte=pwa`; nothing reads it (no analytics), so keep shared URLs clean. */
function stripLaunchParam(): void {
  try {
    const url = new URL(location.href);
    if (!url.searchParams.has('fonte')) return;
    url.searchParams.delete('fonte');
    history.replaceState(history.state, '', url);
  } catch {}
}

function listenInstallPrompt(ctx: AppContext): void {
  let deferred: BeforeInstallPromptEvent | null = null;

  const install = async (): Promise<void> => {
    const prompt = deferred;
    if (!prompt) return;
    // A prompt event can be used only once; the browser fires a new one later if the viewer dismisses it.
    deferred = null;
    ctx.bus.emit('pwa:installable', null);
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } catch (err) {
      console.warn('[pwa] install prompt failed', err);
    }
  };

  window.addEventListener('beforeinstallprompt', (event) => {
    // Our own "Instalar app" button replaces the browser's mini info-bar.
    event.preventDefault();
    deferred = event as BeforeInstallPromptEvent;
    ctx.bus.emit('pwa:installable', { install });
  });

  window.addEventListener('appinstalled', () => {
    deferred = null;
    ctx.bus.emit('pwa:installable', null);
    toast(t('pwa.installed'), { icon: 'check' });
  });
}

function listenConnectivity(): void {
  window.addEventListener('offline', () => toast(t('pwa.offline'), { icon: 'alert', duration: 6000 }));
  window.addEventListener('online', () => toast(t('pwa.online'), { icon: 'check' }));
}

async function registerWorker(): Promise<void> {
  let registration: ServiceWorkerRegistration;
  try {
    registration = await navigator.serviceWorker.register(appUrl('sw.js'), { scope: appRoot() });
  } catch (err) {
    console.warn('[pwa] service worker registration failed', err);
    return;
  }

  let accepted = false;
  let reloading = false;
  let offered: ServiceWorker | null = null;
  let offeredAt = 0;

  const offer = (worker: ServiceWorker) => {
    // The same version is offered again only once its toast is gone: nobody may have seen it (an always-on TV).
    if (offered === worker && Date.now() - offeredAt < UPDATE_TOAST_MS) return;
    offered = worker;
    offeredAt = Date.now();
    toast(t('pwa.update'), {
      icon: 'sparkles',
      duration: UPDATE_TOAST_MS,
      action: {
        label: t('pwa.updateAction'),
        run: () => {
          accepted = true;
          worker.postMessage({ type: 'SKIP_WAITING' });
        },
      },
    });
  };
  const offerWaiting = () => {
    // Not while a newer one installs: that one is offered when it is ready.
    if (registration.waiting && !registration.installing && navigator.serviceWorker.controller) {
      offer(registration.waiting);
    }
  };
  const watch = (worker: ServiceWorker) => {
    worker.addEventListener('statechange', () => {
      // "installed" while a controller exists = an update. The very first install has no controller: stay quiet.
      if (worker.state === 'installed' && navigator.serviceWorker.controller) offer(worker);
    });
  };

  // A version downloaded during an earlier visit may already be waiting, or still be installing: the browser checks
  // for updates on navigation, so `updatefound` may have fired before this ran.
  offerWaiting();
  if (registration.installing) watch(registration.installing);

  registration.addEventListener('updatefound', () => {
    const worker = registration.installing;
    if (worker) watch(worker);
  });

  // The new worker took over after "Atualizar": reload once so page and worker match. The first install also
  // changes the controller (clients.claim) and must not reload, hence `accepted`.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!accepted || reloading) return;
    reloading = true;
    location.reload();
  });

  let lastCheck = Date.now();
  const check = async () => {
    lastCheck = Date.now();
    try {
      await registration.update();
    } catch {}
    // Nothing new to download, but a version still waiting (its toast went unnoticed): offer it again.
    offerWaiting();
  };
  setInterval(() => void check(), UPDATE_CHECK_INTERVAL);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - lastCheck > UPDATE_CHECK_MIN_GAP) void check();
  });
}
