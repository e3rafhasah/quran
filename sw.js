/* القرآن الكريم — service worker
   يعمل من غير إنترنت: يخزّن التطبيق نفسه، وصوت الآيات اللي المستخدم نزّلها. */
var VERSION = 'v6';
var SHELL = 'quran-shell-' + VERSION;
var AUDIO = 'quran-audio-v3';
var IMG = 'quran-pages-v1';
var FONT = 'quran-fonts-v1';
var AUDIO_HOST = 'cdn.islamic.network';
var IMG_HOSTS = ['cdn.jsdelivr.net', 'raw.githubusercontent.com'];
var SHELL_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './pages-data.json',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(SHELL).then(function (c) {
      return Promise.all(SHELL_FILES.map(function (u) {
        return c.add(new Request(u, { cache: 'reload' })).catch(function () { /* one miss must not fail install */ });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== SHELL && k !== AUDIO && k !== IMG && k !== FONT) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function isAudio(url) { return url.hostname === AUDIO_HOST && /\/audio\//.test(url.pathname); }

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (err) { return; }

  /* recitation audio: serve the downloaded copy when there is one */
  if (isAudio(url)) {
    e.respondWith(
      caches.open(AUDIO).then(function (c) {
        return c.match(url.href, { ignoreVary: true, ignoreSearch: false }).then(function (hit) {
          if (hit) return hit;
          return fetch(req);
        });
      }).catch(function () { return fetch(req); })
    );
    return;
  }

  /* mushaf page fonts (one per page): keep them after the first visit */
  if (url.hostname === 'static.qurancdn.com') {
    e.respondWith(
      caches.open(FONT).then(function (c) {
        return c.match(url.href).then(function (hit) {
          if (hit) return hit;
          return fetch(req).then(function (res) {
            if (res && res.ok) c.put(url.href, res.clone());
            return res;
          });
        });
      }).catch(function () { return fetch(req); })
    );
    return;
  }

  /* mushaf page images: serve the downloaded copy when there is one */
  if (IMG_HOSTS.indexOf(url.hostname) >= 0) {
    e.respondWith(
      caches.open(IMG).then(function (c) {
        return c.match(url.href, { ignoreVary: true }).then(function (hit) { return hit || fetch(req); });
      }).catch(function () { return fetch(req); })
    );
    return;
  }

  /* the app itself: network first, cache as the offline fallback */
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(SHELL).then(function (c) { c.put('./index.html', copy); });
        return res;
      }).catch(function () {
        return caches.match('./index.html', { ignoreSearch: true }).then(function (hit) {
          return hit || caches.match('./', { ignoreSearch: true });
        });
      })
    );
    return;
  }

  if (url.origin === self.location.origin) {
    e.respondWith(
      caches.match(req, { ignoreSearch: true }).then(function (hit) {
        if (hit) return hit;
        return fetch(req).then(function (res) {
          if (res && res.ok) {
            var copy = res.clone();
            caches.open(SHELL).then(function (c) { c.put(req, copy); });
          }
          return res;
        });
      })
    );
  }
});

/* ---------- download / delete audio, driven by the page ---------- */
var cancelled = Object.create(null);

self.addEventListener('message', function (e) {
  var d = e.data || {};
  if (d.type === 'cache-audio') { e.waitUntil(cacheAudio(d, e.source, AUDIO)); }
  else if (d.type === 'cache-images') { e.waitUntil(cacheAudio(d, e.source, IMG)); }
  else if (d.type === 'cancel-audio') { cancelled[d.tag] = true; }
  else if (d.type === 'delete-audio') { e.waitUntil(deleteAudio(d, e.source)); }
});

function reply(client, msg) { if (client && client.postMessage) client.postMessage(msg); }

async function cacheAudio(d, client, cacheName) {
  var tag = d.tag || 'x';
  cancelled[tag] = false;
  var urls = d.urls || [];
  var cache = await caches.open(cacheName || AUDIO);
  var total = urls.length, done = 0, failed = 0;
  var queue = urls.slice();
  var WORKERS = 4;

  async function worker() {
    while (queue.length) {
      if (cancelled[tag]) return;
      var u = queue.shift();
      try {
        var hit = await cache.match(u, { ignoreVary: true });
        if (!hit) {
          var res = await fetch(new Request(u, { mode: 'no-cors', credentials: 'omit' }));
          if (res && (res.type === 'opaque' || res.ok)) {
            await cache.put(new Request(u, { mode: 'no-cors' }), res);
          } else { failed++; }
        }
      } catch (err) { failed++; }
      done++;
      if (done % 2 === 0 || done === total) reply(client, { type: 'audio-progress', tag: tag, done: done, total: total, failed: failed });
    }
  }

  await Promise.all(Array.from({ length: WORKERS }, worker));
  reply(client, {
    type: cancelled[tag] ? 'audio-cancelled' : 'audio-done',
    tag: tag, done: done, total: total, failed: failed
  });
  delete cancelled[tag];
}

async function deleteAudio(d, client) {
  var cache = await caches.open(AUDIO);
  var urls = d.urls || [];
  var n = 0;
  for (var i = 0; i < urls.length; i++) {
    if (await cache.delete(urls[i], { ignoreVary: true })) n++;
  }
  reply(client, { type: 'audio-deleted', tag: d.tag, done: n, total: urls.length });
}
