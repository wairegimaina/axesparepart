// Axe Agent app: works with no signal. Pages load fresh from the server when there's a
// connection (so updates show at once) and from the phone's copy when there isn't.
// App files (/assets/…) never change once published, so the saved copy is used first.
// Sales and stock are not handled here: the app keeps them itself and sends them when online.
const CACHE = 'axe-agent-v1'
// Saved copies are looked up by address only: app files never change once published, and
// module scripts are asked for with headers (Origin) that the saved copies don't have.
const ANY = { ignoreVary: true }
const SHELL = '/agent'

self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(caches.open(CACHE).then((c) => c.add(SHELL)).catch(() => {}))
})
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

// The page sends the app files it loaded before this worker was in charge, to save them too.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'cache' || !Array.isArray(event.data.urls)) return
  event.waitUntil(caches.open(CACHE).then((c) => Promise.all(event.data.urls.map((u) =>
    c.match(u, ANY).then((hit) => hit || c.add(u)).catch(() => {})))))
})

const save = (key, res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(key, copy)) } return res }

self.addEventListener('fetch', (event) => {
  const req = event.request
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).then((r) => save(SHELL, r)).catch(() => caches.match(SHELL, ANY)))
    return
  }
  if (url.pathname.startsWith('/assets/') || /\.(png|svg|ico|webmanifest|woff2?)$/.test(url.pathname)) {
    event.respondWith(caches.match(req, ANY).then((hit) => hit || fetch(req).then((r) => save(req, r))))
  }
})
