const CACHE = 'prepa-marathon';
const FILES = ['./', 'index.html', 'style.css', 'src/app.js', 'src/plan.js', 'src/review.js', 'src/coros.js', 'src/calendar.js', 'src/journey.js', 'vendor/leaflet.js', 'vendor/leaflet.css', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
});

// Réseau d'abord pour recevoir les mises à jour, copie locale sans connexion.
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== location.origin) return;
  event.respondWith(
    // no-cache : sinon le navigateur peut resservir une ancienne version pendant 10 minutes.
    fetch(event.request.url, { cache: 'no-cache' })
      .then(async (response) => {
        if (response.ok) await (await caches.open(CACHE)).put(event.request, response.clone());
        return response;
      })
      .catch(async () => (await caches.match(event.request, { ignoreSearch: true })) ?? Response.error()),
  );
});
