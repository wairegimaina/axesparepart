// My Shop app: always loads fresh pages from the server (no caching, so updates show at once).
// It only steps in when there is no connection, to show a clear "you're offline" page
// instead of the browser's error screen.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

const OFFLINE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>My Shop: offline</title><style>body{margin:0;min-height:100svh;display:grid;place-items:center;background:#0b1b3f;color:#fff;font-family:system-ui,sans-serif;text-align:center;padding:24px}
button{margin-top:16px;padding:10px 18px;border:0;border-radius:8px;background:#facc15;color:#0b1b3f;font-weight:600;font-size:15px}</style></head>
<body><div><h1 style="font-size:22px">No internet connection</h1><p style="opacity:.8">My Shop needs the internet to load your stock and sales.<br>Check the Wi-Fi or data and try again.</p>
<button onclick="location.reload()">Try again</button></div></body></html>`

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return
  event.respondWith(fetch(event.request).catch(() => new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })))
})
