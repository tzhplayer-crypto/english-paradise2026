/* eslint-disable no-restricted-globals */
/**
 * English Paradise — Service Worker (PWA Foundation + Web Push Notifications)
 *
 * Design rules:
 * - Zero caching: NEVER call event.respondWith(), caches.open(), cache.put(), cache.add(), or cache.addAll().
 * - Never intercept API requests (/api/*, /uploads/*), authentication, payments, or Firestore traffic.
 * - Full standards-compliant Web Push presentation, same-origin safe notification click routing,
 *   and graceful subscription change notification.
 */

const LEGACY_CACHE_PREFIXES = ['eclub4u-', 'english-paradise-'];
const DEFAULT_NOTIFICATION_ICON = '/icons/icon-192x192.png?v=ep20261224';

function sanitizeRelativeUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '/';
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 200) return '/';
  if (!trimmed.startsWith('/')) return '/';
  if (trimmed.startsWith('//')) return '/';
  if (trimmed.indexOf('\\') !== -1) return '/';
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return '/';
  if (/^\/[a-z]+:/i.test(trimmed)) return '/';
  return trimmed;
}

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
  // Pass through untouched so Firebase Auth, API routing, payments, and deployments stay fresh.
});

// Web Push display handler (background & foreground safe)
self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json() || {};
    } catch {
      try {
        payload = { body: event.data.text() };
      } catch {
        payload = {};
      }
    }
  }

  const title =
    typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim().slice(0, 80)
      : 'English Paradise';
  const body =
    typeof payload.body === 'string' && payload.body.trim()
      ? payload.body.trim().slice(0, 240)
      : 'You have a new update on English Paradise.';
  const url = sanitizeRelativeUrl(payload.url || '/');
  const category =
    typeof payload.category === 'string' ? payload.category.slice(0, 40) : 'admin_announcement';
  const campaignId =
    typeof payload.campaignId === 'string' ? payload.campaignId.slice(0, 128) : '';
  const tag =
    typeof payload.tag === 'string' && payload.tag.trim()
      ? payload.tag.trim().slice(0, 128)
      : campaignId || 'english-paradise-notification';

  const options = {
    body,
    icon: DEFAULT_NOTIFICATION_ICON,
    badge: DEFAULT_NOTIFICATION_ICON,
    tag,
    renotify: false,
    timestamp: typeof payload.timestamp === 'number' ? payload.timestamp : Date.now(),
    data: {
      url,
      category,
      campaignId,
    },
  };

  event.waitUntil(
    (async () => {
      // Notify any visible app tabs so foreground UI can stay aware without forcing a reload
      const openClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of openClients) {
        try {
          client.postMessage({
            type: 'PUSH_NOTIFICATION_RECEIVED',
            payload: { title, body, url, category, campaignId, tag },
          });
        } catch {
          // Ignore individual client messaging errors
        }
      }
      await self.registration.showNotification(title, options);
    })()
  );
});

// Notification click handler with strict same-origin relative URL validation
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl =
    (event.notification && event.notification.data && event.notification.data.url) || '/';
  const targetPath = sanitizeRelativeUrl(rawUrl);
  const absoluteTarget = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    (async () => {
      const clientsList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of clientsList) {
        try {
          const clientUrl = new URL(client.url);
          if (clientUrl.origin === self.location.origin && 'focus' in client) {
            await client.focus();
            client.postMessage({
              type: 'PUSH_NOTIFICATION_CLICK',
              url: targetPath,
            });
            return client;
          }
        } catch {
          // Continue searching or open a new window
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(absoluteTarget);
      }
      return undefined;
    })()
  );
});

// Notify open clients when browser rotates push subscription keys
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const clientsList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of clientsList) {
        try {
          client.postMessage({
            type: 'PUSH_SUBSCRIPTION_CHANGE',
          });
        } catch {
          // Ignore client messaging error
        }
      }
    })()
  );
});
