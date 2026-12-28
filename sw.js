// Offline-first service worker for Faultline Rush 3D.
// Cache-first with network fallback. Bump VERSION whenever any shell file changes.
const VERSION = 'fr3d-v2-stages-3';
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
  'src/main.js', 'src/audio.js', 'src/camera.js', 'src/cars.js', 'src/fx.js', 'src/hud.js', 'src/input.js',
  'src/pbr.js', 'src/physics.js', 'src/postfx.js', 'src/rivals.js', 'src/scenery.js', 'src/shaders.js',
  'src/stages.js', 'src/track.js', 'src/trackdata.js',
  'vendor/three.module.js', 'vendor/three.core.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('fr3d-') && k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  const nav = req.mode === 'navigate';
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    // Query strings (?q=low, ?touch) never change the shell, so match without them.
    const hit = await cache.match(req, { ignoreSearch: true }) || (nav ? await cache.match('index.html') : undefined);
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res && res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    } catch (err) {
      if (nav) { const shell = await cache.match('index.html'); if (shell) return shell; }
      return new Response('', { status: 504, statusText: 'Offline' });
    }
  })());
});
