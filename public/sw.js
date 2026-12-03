/*
 * ChiquinhaTV service worker.
 *
 * Goals: open instantly, keep working on a flaky connection and show the app shell offline, while never storing
 * anything that belongs to YouTube (videos, thumbnails) or to the viewer. grade.json does carry YouTube API data
 * (titles, durations), which may not be kept for more than 30 days: a copy is stored and served only while its
 * `generatedAt` is less than 30 days old, and deleted after that.
 *
 *   navigations (index, /kids/, privacidade, travar-tela)  network first (4 s), cached shell as fallback (also on a 5xx)
 *   grade.json                                 network first (4 s), cached copy (< 30 days old) as fallback (also on an
 *                                              HTTP error)
 *   /assets/* (hashed, immutable)              cache first
 *   other same-origin files (icons, manifests) stale-while-revalidate
 *
 * Two installable apps share this one worker (it lives at the root, so its scope covers /kids/ too): the main app
 * (manifest.webmanifest, scope ./) and "ChiquinhaTV Infantil" (kids/manifest.webmanifest, scope ./kids/).
 *   cross-origin (youtube.com, youtube-nocookie.com, ytimg.com, googlevideo.com, the Worker…)  network only, never cached
 *
 * The version below is stamped at build time by scripts/build-pages.ts (hash of the built pages), so every deploy
 * installs a new worker; the page shows "Nova versão disponível" and activates it only when the viewer agrees
 * (message {type: 'SKIP_WAITING'}).
 *
 * Cache names carry the app's path (chiquinhatv-/chiquinhatv/-shell-<version>): CacheStorage belongs to the whole
 * origin, so two deployments on one origin (user.github.io/chiquinhatv/ and user.github.io/chiquinhatv-beta/) must
 * not delete each other's caches when they update.
 */
const VERSION = '__BUILD_VERSION__';

/** App root, e.g. https://user.github.io/chiquinhatv/ (the worker lives at the root and controls it). */
const ROOT = new URL('./', self.registration.scope).href;
const at = (path) => new URL(path, ROOT).href;

const PREFIX = `chiquinhatv-${new URL(ROOT).pathname}-`;
const SHELL = `${PREFIX}shell-${VERSION}`;
const RUNTIME = `${PREFIX}runtime-${VERSION}`;
const ASSETS = `${PREFIX}assets-${VERSION}`;
/** Names used by workers from before the names carried the path (chiquinhatv-shell-<version>…). */
const UNSCOPED_CACHE = /^chiquinhatv-(?:shell|runtime|assets)-/;
const NETWORK_TIMEOUT_MS = 4000;
/** YouTube API data may be kept for at most 30 days (Developer Policies III.E.4). */
const API_DATA_MAX_AGE_MS = 30 * 86_400_000;

const ROOT_PAGE = at('./');
const KIDS_PAGE = at('kids/');
const GRADE = at('grade.json');
const ASSETS_DIR = at('assets/');

/** Shell files fetched at install. The pages are parsed to also precache the hashed bundles they reference. */
const SHELL_PAGES = [ROOT_PAGE, KIDS_PAGE];
const SHELL_FILES = [
  at('privacidade.html'),
  at('travar-tela.html'),
  at('manifest.webmanifest'),
  at('kids/manifest.webmanifest'),
  at('theme-init.js'),
  at('icons/logo.svg'),
  at('icons/icon-192.png'),
  at('icons/apple-touch-icon.png'),
  GRADE,
];

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL, RUNTIME, ASSETS]);
      const names = await caches.keys();
      await Promise.all(names.filter((n) => isOldCache(n, keep)).map((n) => caches.delete(n)));
      // A version that waited long before taking over may hold an expired grade.json (never fail activation over it).
      await caches
        .open(RUNTIME)
        .then(freshCachedGrade)
        .catch(() => undefined);
      if (self.registration.navigationPreload) {
        try {
          await self.registration.navigationPreload.enable();
        } catch {
          /* not supported: plain network-first */
        }
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

/*
 * Program reminders shown through this worker (Android only allows notifications from a service worker): the guide
 * passes data.url (the app tuned to the channel) and tag 'chiquinhatv-reminder:<channelId>|<start>'. A click focuses
 * an open ChiquinhaTV tab (which tunes the channel itself, see reminderEngine.ts) or opens the URL.
 */
self.addEventListener('notificationclick', (event) => {
  const notification = event.notification;
  notification.close();
  const data = notification.data && typeof notification.data === 'object' ? notification.data : {};
  let target = ROOT_PAGE;
  try {
    // Only our own pages: a notification never opens anything else.
    const url = new URL(String(data.url || ''), ROOT);
    if (url.href.startsWith(ROOT)) target = url.href;
  } catch {
    /* no or bad URL: the app root */
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.filter((c) => c.url.startsWith(ROOT));
      // Prefer the tab already on the same entry (/kids/ or the root), then any ChiquinhaTV tab.
      const sameEntry = (c) => new URL(c.url).pathname === new URL(target).pathname;
      const client = open.find(sameEntry) || open[0];
      if (client) {
        client.postMessage({ type: 'chiquinhatv:notification-click', tag: notification.tag, url: target });
        try {
          await client.focus();
          return;
        } catch {
          /* focusing is not allowed here: open a window instead */
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(target);
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return; // HEAD (clock sync), POST (reports): straight to the network.

  const url = new URL(request.url);
  // YouTube, its thumbnails and video hosts, the Worker, anything not ours: never cached, never touched.
  if (url.origin !== self.location.origin) return;
  if (!url.href.startsWith(ROOT)) return;
  if (url.pathname.endsWith('.map') || url.href === at('sw.js')) return;

  if (request.mode === 'navigate') {
    event.respondWith(navigation(event));
    return;
  }
  if (url.href.split('?')[0] === GRADE) {
    event.respondWith(gradeNetworkFirst(request));
    return;
  }
  if (url.href.startsWith(ASSETS_DIR)) {
    event.respondWith(cacheFirst(request, ASSETS));
    return;
  }
  event.respondWith(staleWhileRevalidate(event, RUNTIME));
});

// ---------------------------------------------------------------------------------------------------------------

/** An older version of this deployment's caches, or one from a worker that did not scope its names. */
function isOldCache(name, keep) {
  if (keep.has(name)) return false;
  if (UNSCOPED_CACHE.test(name)) return true;
  // Only <kind>-<version> right after our own prefix: never a cache of a deployment whose path merely starts like ours.
  return name.startsWith(PREFIX) && /^(?:shell|runtime|assets)-[^/]*$/.test(name.slice(PREFIX.length));
}

async function precache() {
  const shell = await caches.open(SHELL);
  const assets = await caches.open(ASSETS);
  const runtime = await caches.open(RUNTIME);

  const bundles = new Set();
  // The root page is required (no shell, no install); the kids page is optional.
  for (const page of SHELL_PAGES) {
    try {
      const res = await fetch(page, { cache: 'reload' });
      if (!res.ok) throw new Error(`${page}: HTTP ${res.status}`);
      const html = await res.clone().text();
      await shell.put(page, res);
      for (const ref of assetRefs(html, page, /\b(?:src|href)\s*=\s*"([^"]+)"/g)) bundles.add(ref);
    } catch (err) {
      if (page === ROOT_PAGE) throw err;
    }
  }
  // Bundles first; stylesheets also point at fonts, which the first visit loads before this worker is in control.
  const nested = new Set();
  await Promise.allSettled(
    [...bundles].map(async (url) => {
      const res = await fetch(url, { cache: 'reload' });
      if (!res.ok) return;
      if (url.endsWith('.css')) {
        const css = await res.clone().text();
        for (const ref of assetRefs(css, url, /url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) nested.add(ref);
      }
      await assets.put(url, res);
    }),
  );
  await Promise.allSettled([...nested].map((url) => assets.add(new Request(url, { cache: 'reload' }))));
  await Promise.allSettled(
    SHELL_FILES.map(async (url) => {
      const res = await fetch(url, { cache: 'reload' });
      if (!res.ok || (url === GRADE && !(await isFreshGrade(res)))) return;
      await (url.endsWith('.html') ? shell : runtime).put(url, res);
    }),
  );
}

/** Hashed bundle URLs (inside /assets/) referenced by a page or a stylesheet; `re` captures the URL in group 1. */
function assetRefs(text, base, re) {
  const out = [];
  let m;
  while ((m = re.exec(text))) {
    try {
      const url = new URL(m[1], base);
      if (url.href.startsWith(ASSETS_DIR) && !url.pathname.endsWith('.map')) out.push(url.href);
    } catch {
      /* not a URL */
    }
  }
  return out;
}

/** The cached page that can serve a navigation offline, or null when the path is not one of our pages. */
function shellKeyFor(url) {
  const path = url.href.split(/[?#]/)[0];
  if (path === ROOT_PAGE || path === at('index.html')) return ROOT_PAGE;
  if (path === KIDS_PAGE || path === at('kids/index.html')) return KIDS_PAGE;
  if (path === at('privacidade.html') || path === at('travar-tela.html')) return path;
  return null;
}

async function navigation(event) {
  const url = new URL(event.request.url);
  const key = shellKeyFor(url);
  const cache = await caches.open(SHELL);

  const network = (async () => {
    const preloaded = await event.preloadResponse;
    const res = preloaded || (await fetch(event.request));
    if (res.ok && key) await cache.put(key, res.clone());
    return res;
  })();
  // Keep the preload / cache update alive even if the cached copy answers first.
  event.waitUntil(network.catch(() => undefined));
  // On one of our pages, a server error (the host during an incident or a deploy) counts as no answer: the cached
  // copy is better than the host's error page. Without a cached copy, the error itself is returned (below).
  const usable = key ? network.then(rejectServerError) : network;

  try {
    return await withTimeout(usable, key ? NETWORK_TIMEOUT_MS : 0);
  } catch {
    if (key) {
      const cached = await cache.match(key);
      if (cached) return cached;
    }
    // Offline on a page we do not keep (e.g. /c/101/): go to the app, keeping the channel when we can tell it.
    if (!key) {
      const channel = /\/c\/(\d+)\/?$/.exec(url.pathname);
      const target = new URL(ROOT_PAGE);
      if (channel) target.searchParams.set('canal', channel[1]);
      if (await cache.match(ROOT_PAGE)) return Response.redirect(target.href, 302);
    }
    // Still waiting for the network (or its error page) is better than nothing when no copy is cached.
    return network;
  }
}

/** grade.json: network first; on a slow or missing network, or an HTTP error, the cached copy while its data is fresh. */
async function gradeNetworkFirst(request) {
  const cache = await caches.open(RUNTIME);
  const network = fetch(request).then(async (res) => {
    if (res.ok && (await isFreshGrade(res))) await cache.put(GRADE, res.clone());
    return res;
  });
  try {
    return await withTimeout(
      network.then((res) => {
        if (!res.ok) throw res;
        return res;
      }),
      NETWORK_TIMEOUT_MS,
    );
  } catch {
    // No fresh copy: the network's own answer, error status included (the page reports it).
    return (await freshCachedGrade(cache)) || network;
  }
}

/** Passes a response through, or rejects with it when it is a server error (5xx). */
function rejectServerError(res) {
  if (res.status >= 500) throw res;
  return res;
}

/** True when a grade.json response was generated less than 30 days ago (its YouTube data may still be kept). */
async function isFreshGrade(res) {
  try {
    const { generatedAt } = await res.clone().json();
    return Date.now() - Date.parse(generatedAt) < API_DATA_MAX_AGE_MS;
  } catch {
    return false;
  }
}

/** The cached grade.json while it is fresh; an expired copy is deleted, never served. */
async function freshCachedGrade(cache) {
  const hit = await cache.match(GRADE);
  if (!hit) return undefined;
  if (await isFreshGrade(hit)) return hit;
  await cache.delete(GRADE);
  return undefined;
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) await cache.put(request, res.clone());
  return res;
}

async function staleWhileRevalidate(event, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(event.request, { ignoreSearch: true });
  const update = fetch(event.request).then(async (res) => {
    if (res.ok) await cache.put(event.request, res.clone());
    return res;
  });
  if (hit) {
    event.waitUntil(update.catch(() => undefined));
    return hit;
  }
  return update;
}

/** Resolves like `promise`, or rejects after `ms` (0 = no timeout). */
function withTimeout(promise, ms) {
  if (!ms) return promise;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
