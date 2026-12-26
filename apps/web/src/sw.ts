/// <reference lib="webworker" />

/**
 * Keeps the app itself available offline. It stores only the static files of one build.
 * It never touches /api: the saved scorecard is a separate, consistent record in IndexedDB, and
 * chat, picks and sign-in must never be answered from a cache.
 */
declare const self: ServiceWorkerGlobalScope;
/** Replaced at build time with this build's files. */
declare const __PRECACHE__: string[];

export {};

const FILES = __PRECACHE__;
/** Names change with every build, so the list itself identifies the version. */
const VERSION = [...FILES.join()].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) | 0, 7);
const CACHE = `krikbuzz-shell-${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  const dropOldBuilds = async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)));
    await self.clients.claim();
  };
  event.waitUntil(dropOldBuilds());
});

/** A network that is this slow is treated as no network. The saved page opens instead. */
const PAGE_TIMEOUT_MS = 4000;

/** The newest page when the server can give one, or the stored one when it cannot. */
async function openPage(request: Request): Promise<Response> {
  const saved = await caches.match('/');
  if (!saved) return fetch(request);
  try {
    const page = await fetch(request, { signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
    return page.status < 500 ? page : saved;
  } catch {
    return saved;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws') return;
  if (request.mode === 'navigate') event.respondWith(openPage(request));
  else event.respondWith(caches.match(request).then((saved) => saved ?? fetch(request)));
});
