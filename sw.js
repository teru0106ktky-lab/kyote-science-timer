const CACHE_NAME = 'chemcore-lab-v4';
const STATIC_ASSETS = ['./', './index.html', './manifest.json', './icon.svg'];

function normalizeRequest(req) {
  const url = new URL(req.url);
  return new Request(url.origin + url.pathname, { method: 'GET' });
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(STATIC_ASSETS);
      // Best-effort precache of data/list.json and all listed datasets on install
      try {
        const listRes = await fetch('./data/list.json', { cache: 'no-cache' });
        if (listRes && listRes.ok) {
          const listClone = listRes.clone();
          await cache.put(normalizeRequest(new Request(new URL('./data/list.json', self.location.href).href)), listClone);
          const list = await listRes.json();
          const files = [
            ...(list.master || []).map((x) => x.file),
            ...(list.drill || []).map((x) => x.file),
            ...(list.exam || []).map((x) => x.file)
          ];
          await Promise.all(files.map(async (f) => {
            try {
              const fileUrl = new URL(`./data/${f}`, self.location.href).href;
              const r = await fetch(fileUrl, { cache: 'no-cache' });
              if (r && r.ok) await cache.put(normalizeRequest(new Request(fileUrl)), r.clone());
            } catch {}
          }));
        }
      } catch {}
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'CACHE_URLS' && Array.isArray(e.data.urls)) {
    e.waitUntil(
      caches.open(CACHE_NAME).then((cache) =>
        Promise.all(e.data.urls.map(async (u) => {
          try {
            const abs = new URL(u, self.location.href).href;
            const r = await fetch(abs, { cache: 'no-cache' });
            if (r && r.ok) await cache.put(normalizeRequest(new Request(abs)), r.clone());
          } catch {}
        }))
      )
    );
  }
});

async function fetchWithTimeout(req, ms = 4000) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(req, { signal: ctrl.signal });
    clearTimeout(id);
    return res;
  } catch (err) {
    clearTimeout(id);
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;

  const cleanReq = normalizeRequest(e.request);

  // Navigation requests (opening app / PWA launch): Network-first with fast fallback to cached index.html
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetchWithTimeout(e.request, 3500)
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(new Request(new URL('./index.html', self.location.href).href), clone));
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(cleanReq, { ignoreSearch: true });
          if (cached) return cached;
          return caches.match(new Request(new URL('./index.html', self.location.href).href), { ignoreSearch: true });
        })
    );
    return;
  }

  // JSON datasets: Network-first with timeout, always keyed by clean URL (ignoreSearch: true)
  if (url.pathname.includes('/data/') || url.pathname.endsWith('.json')) {
    e.respondWith(
      fetchWithTimeout(e.request, 4500)
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(cleanReq, clone));
          }
          return res;
        })
        .catch(() => caches.match(cleanReq, { ignoreSearch: true }))
    );
    return;
  }

  // Static assets: Cache-first with background update
  e.respondWith(
    caches.match(cleanReq, { ignoreSearch: true }).then((cached) => {
      const networkFetch = fetch(e.request)
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(cleanReq, clone));
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
