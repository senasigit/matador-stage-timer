/* Matador Stage Timer — service worker (hanya versi online / https).
 * Menyimpan aplikasi di perangkat supaya halaman tetap bisa dibuka
 * saat sinyal internet di venue putus atau lambat. */
'use strict';

var SHELL = 'st-shell-v1';
var FB = '/__/firebase/13.5.1/';
var PRECACHE = [
  '/', '/controller', '/display', '/hp',
  '/css/ui.css', '/css/controller.css',
  '/js/core.js', '/js/engine.js', '/js/app.js', '/js/qr.js', '/js/docview.js', '/js/controller.js',
  '/favicon.svg',
  '/__/firebase/init.json',
  FB + 'firebase-app-compat.js', FB + 'firebase-database-compat.js',
  '/vendor/pdfjs/pdf.min.mjs', '/vendor/pdfjs/pdf.worker.min.mjs'
];
// Alamat pendek → halaman aslinya (untuk dipakai saat offline).
var ALIAS = { '/foh': '/controller', '/layar': '/display', '/remote': '/hp', '/index.html': '/',
  '/controller.html': '/controller', '/display.html': '/display', '/hp.html': '/hp' };
var NET_TIMEOUT = 3000;

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(SHELL).then(function (c) {
    // satu per satu: satu file gagal tidak menggagalkan semuanya
    return Promise.all(PRECACHE.map(function (u) {
      return fetch(u, { cache: 'reload' }).then(function (r) { if (r.ok) return c.put(u, r); }).catch(function () {});
    }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.map(function (k) {
      if (k.indexOf('st-shell-') === 0 && k !== SHELL) return caches.delete(k);
    }));
  }).then(function () { return self.clients.claim(); }));
});

function cacheKey(url) {
  var p = url.pathname;
  if (ALIAS[p]) return ALIAS[p];
  return p;
}

function fromCache(key) {
  return caches.open(SHELL).then(function (c) { return c.match(key, { ignoreSearch: true }); });
}

function save(key, res) {
  if (!res || !res.ok || res.type === 'opaque') return;
  var copy = res.clone();
  caches.open(SHELL).then(function (c) { return c.put(key, copy); }).catch(function () {});
}

// Jaringan dulu (supaya selalu versi terbaru); kalau lambat > 3 detik atau gagal, pakai salinan.
function networkFirst(req, key) {
  return new Promise(function (resolve) {
    var done = false;
    function finish(r) { if (!done && r) { done = true; resolve(r); } }
    var net = fetch(req).then(function (res) { save(key, res); return res; });
    var timer = setTimeout(function () {
      fromCache(key).then(finish);
    }, NET_TIMEOUT);
    net.then(function (res) { clearTimeout(timer); finish(res); }, function () {
      clearTimeout(timer);
      fromCache(key).then(function (c) {
        finish(c || new Response('Offline — halaman ini belum pernah dibuka di perangkat ini.', {
          status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        }));
      });
    });
  });
}

// Salinan dulu (file yang tidak pernah berubah: SDK Firebase, PDF.js).
function cacheFirst(req, key) {
  return fromCache(key).then(function (c) {
    if (c) return c;
    return fetch(req).then(function (res) { save(key, res); return res; });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;          // database Firebase dll. dibiarkan
  if (url.pathname.indexOf('/__stfile/') === 0) return;
  if (url.pathname === '/sw.js') return;
  var key = cacheKey(url);
  if (url.pathname.indexOf(FB) === 0 || url.pathname.indexOf('/vendor/') === 0) {
    e.respondWith(cacheFirst(req, key));
    return;
  }
  e.respondWith(networkFirst(req, key));
});
