/**
 * Service Worker PWA di ThumbPulse (zero dipendenze, path relativi compatibili con GitHub Pages).
 * Strategia: network-first con fallback su cache locale -> online ricevi subito gli aggiornamenti,
 * offline (o in modalità aereo) il gioco si avvia istantaneamente dalla cache precachata.
 */

const CACHE_NAME = 'thumbpulse-v1';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './src/config.js',
  './src/main.js',
  './src/core/audio.js',
  './src/core/effects.js',
  './src/core/hud.js',
  './src/core/input.js',
  './src/core/session.js',
  './src/core/stage.js',
  './src/core/storage.js',
  './src/core/ui.js',
  './src/games/classic/engine.js',
  './src/games/classic/patterns.js',
  './src/games/classic/renderer.js',
  './src/games/link-clear/board.js',
  './src/games/link-clear/cards.js',
  './src/games/link-clear/chain-rules.js',
  './src/games/link-clear/config.js',
  './src/games/link-clear/engine.js',
  './src/games/link-clear/modes.js',
  './src/games/link-clear/renderer.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          PRECACHE_ASSETS.map((url) =>
            cache.add(new Request(url, { cache: 'reload' }))
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
          const copy = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return networkResponse;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const fallback = await caches.match('./index.html');
          if (fallback) return fallback;
        }
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      })
  );
});
