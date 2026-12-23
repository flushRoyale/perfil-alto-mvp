// Perfil Alto service worker (§10.10). Served at /sw.js by the platform, which replaces the two placeholders below:
// the precache list (hashed /static/ files + /offline) and the build hash that names the cache.
// Rules: navigations are network-only and fall back to the cached /offline; /static/* is cache-first; everything else
// is network-only and NEVER written to the cache (no personal page is ever stored on the phone).
'use strict';
const PRECACHE = '__PRECACHE__';
const VERSION = '__VERSION__';
const CACHE = 'pa-static-' + VERSION;
const OFFLINE = '/offline';

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(PRECACHE); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(function () {
      return caches.open(CACHE).then(function (c) { return c.match(OFFLINE); }).then(function (r) { return r || Response.error(); });
    }));
    return;
  }
  if (url.pathname.indexOf('/static/') === 0) {
    event.respondWith(caches.open(CACHE).then(function (c) {
      return c.match(req).then(function (hit) { return hit || fetch(req); });
    }));
  }
  // everything else: the browser goes to the network; nothing is cached
});
