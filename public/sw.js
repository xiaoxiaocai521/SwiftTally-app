// 只预存公开的起草页面，绝不缓存应用 HTML、RSC、账本/API 响应或附件。
const prefix = 'swift-offline-shell-'
const version = prefix + '1'
const assets = [
  '/offline.html',
  '/offline.css',
  '/offline-page.mjs',
  '/offline-store.mjs',
  '/offline-192.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(version)
      await shell.addAll(
        assets.map(
          (path) =>
            new Request(path, {
              credentials: 'omit',
              cache: 'reload',
              redirect: 'error',
            }),
        ),
      )
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const old = (await caches.keys()).filter((name) => name.startsWith(prefix) && name !== version)
      await Promise.all(old.map((name) => caches.delete(name)))
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (!url.search && assets.includes(url.pathname)) {
    event.respondWith(caches.match(url.pathname, { cacheName: version }).then((hit) => hit || fetch(request)))
    return
  }
  if (request.mode !== 'navigate' || !/^\/(?:b(?:\/.*)?|new|settings|inbox)?$/.test(url.pathname)) return
  event.respondWith(
    fetch(request).catch(async () => {
      const page = await caches.match('/offline.html', { cacheName: version })
      return page || Response.error()
    }),
  )
})
