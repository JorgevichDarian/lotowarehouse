/* LoToWarehouse móvil: guarda la app para que abra sin señal. Primero la red (última versión),
   si no hay, la copia guardada. Los datos de Firebase no pasan por acá. */
const CACHE = 'lotowarehouse-movil-frente2b1217';
const BASICO = ['./', './index.html', './movil.js', './movil.css', './manifest.webmanifest', './icono-192.png',
  '../lt-firebase.js', '../firebase-config.js', '../semilla.js', '../logos.js', '../ubicar.js', '../skus.json', '../vendor/leaflet/leaflet.js', '../vendor/leaflet/leaflet.css'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(BASICO)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copia = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copia)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
