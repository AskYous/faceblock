// Offline shell. The app is useless without its detector and model, so those
// are cached on install: after the first visit it opens and works with no
// network at all, which is also the only way to be sure nothing is uploaded.
const VERSION = 'faceblock-v5';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './detect.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './vendor/wasm/vision_bundle.js',
  './vendor/wasm/vision_wasm_internal.js',
  './vendor/wasm/vision_wasm_internal.wasm',
  './vendor/wasm/vision_wasm_nosimd_internal.js',
  './vendor/wasm/vision_wasm_nosimd_internal.wasm',
  './vendor/models/blaze_face_short_range.tflite',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  // Dev harnesses and test images are not part of the offline shell.
  const url = new URL(request.url);
  if (!url.pathname.startsWith(new URL('./', self.registration.scope).pathname)) return;

  // Pages and the app's own small files are network-first, so a new build is
  // picked up on the next load. Only the heavy, never-changing vendor files
  // (runtime + model, ~20 MB) are cache-first, which is what keeps offline use
  // fast and cheap.
  const isPage = request.mode === 'navigate' || request.destination === 'document';
  const isImmutable = url.pathname.includes('/vendor/') || url.pathname.includes('/icons/');

  if (isPage || !isImmutable) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((cache) => cache.put(request, copy));
          return res;
        })
        .catch(() => caches.match(request).then((hit) => hit || caches.match('./index.html'))),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((hit) => {
      if (hit) return hit;
      return fetch(request).then((res) => {
        const copy = res.clone();
        caches.open(VERSION).then((cache) => cache.put(request, copy));
        return res;
      });
    }),
  );
});
