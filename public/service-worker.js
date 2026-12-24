/* eslint-disable no-restricted-globals */
/**
 * English Paradise — Minimal Safe Service Worker (PWA Foundation)
 *
 * Design rules:
 * - Never cache API requests (/api/*, /uploads/*).
 * - Never cache authentication requests (/__/auth/*, /__/firebase/*, Google/Firebase auth domains).
 * - Never cache payment requests or sensitive user data.
 * - Never interfere with Firebase Authentication or Cloudflare Worker routing.
 * - Pass all network requests straight through so deployments never serve stale assets.
 * - Lifecycle handlers and push/notificationclick hooks are scaffolded for future Web Push support.
 */

const LEGACY_CACHE_PREFIXES = ['eclub4u-', 'english-paradise-'];

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      if (typeof caches !== 'undefined') {
        const cacheNames = await caches.keys();
        await Promise.all(
          cacheNames
            .filter((name) => LEGACY_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix)))
            .map((name) => caches.delete(name))
        );
      }
      await self.clients.claim();
    })()
  );
});

// Intentionally non-intercepting fetch handler:
// All API, auth, payment, Firestore, and app asset requests go directly to the network.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!request || request.method !== 'GET') return;
  // Do not call event.respondWith() so Firebase Auth, API routing, payments, and deployments remain untouched.
});

// Future Web Push notification hook (backend subscription & delivery not yet implemented).
self.addEventListener('push', () => {
  // Reserved for future Web Push payload handling.
});

// Future notification click handler.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl =
    (event.notification && event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    (async () => {
      const clientsList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientsList) {
        if ('focus' in client) {
          try {
            const clientUrl = new URL(client.url);
            if (clientUrl.origin === self.location.origin) {
              if ('navigate' in client) {
                await client.navigate(targetUrl);
              }
              return client.focus();
            }
          } catch {
            // Fall through to opening a new window.
          }
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })()
  );
});
