/* Bantu Gambar — service worker: semua file disimpan di perangkat supaya jalan offline.
   Kalau kamu ubah file app, naikkan angka VERSION di bawah agar cache diperbarui. */
const VERSION = 'v1';
const CACHE = 'bantu-gambar-' + VERSION;
const FILES = [
  './',
  'index.html',
  'app.css',
  'app.js',
  'icon.svg',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'manifest.webmanifest'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('bantu-gambar-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Buka halaman (navigasi) -> selalu sajikan index.html dari cache kalau offline
    const cached = await cache.match(req, { ignoreSearch: true })
      || (req.mode === 'navigate' ? await cache.match('index.html') : undefined);

    const refresh = fetch(req).then((res) => {
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    });

    if (cached) {
      refresh.catch(() => {});      // perbarui diam-diam di belakang layar kalau ada internet
      return cached;
    }
    try { return await refresh; }
    catch (_) { return Response.error(); }
  })());
});
