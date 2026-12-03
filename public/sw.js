const CACHE_NAME = 'ypti-erp-shell-v4';
const SHELL_ASSETS = [
  '/icon-192.png',
  '/icon-512.png',
  '/logo.png',
  '/ypti-logo.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/') || request.mode === 'navigate') {
    return;
  }

  if (SHELL_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request))
    );
  }
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'PT YPTI Tool Room ERP',
    body: 'Ada pembaruan operasional baru di sistem Tool Room.',
    url: '/',
    tag: 'ypti-erp-notification',
    urgent: false,
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = {
        title: parsed.title || payload.title,
        body: parsed.body || payload.body,
        url: parsed.url || payload.url,
        tag: parsed.tag || payload.tag,
        urgent: Boolean(parsed.urgent),
      };
    } catch {
      const text = event.data.text();
      if (text) {
        payload.body = text;
      }
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: payload.tag,
      renotify: true,
      requireInteraction: payload.urgent,
      data: { url: payload.url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = (event.notification.data && event.notification.data.url) || '/';
  const targetUrl = new URL(rawUrl, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      const preferredClient =
        clientList.find((c) => c.url.startsWith(self.location.origin) && c.focused) ||
        clientList.find((c) => c.url.startsWith(self.location.origin) && 'focus' in c);

      if (preferredClient) {
        return preferredClient
          .focus()
          .then((focusedClient) => {
            if (focusedClient && 'navigate' in focusedClient) {
              return focusedClient.navigate(targetUrl).catch(() =>
                self.clients.openWindow ? self.clients.openWindow(targetUrl) : undefined
              );
            }
            if (self.clients.openWindow) {
              return self.clients.openWindow(targetUrl);
            }
            return focusedClient;
          })
          .catch(() => (self.clients.openWindow ? self.clients.openWindow(targetUrl) : undefined));
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
