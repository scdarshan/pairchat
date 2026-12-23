/* PairChat service worker: decrypts push notifications on-device and shows them. */
const SCOPE = self.registration.scope;
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

function b64u(s) {
  const p = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(p);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getKey(space) {
  return new Promise((res) => {
    const r = indexedDB.open('pairchat', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('keys');
    r.onerror = () => res(null);
    r.onsuccess = () => {
      try {
        const g = r.result.transaction('keys').objectStore('keys').get(space);
        g.onsuccess = () => res(g.result || null);
        g.onerror = () => res(null);
      } catch (_) {
        res(null);
      }
    };
  });
}

async function decrypt(d) {
  try {
    const key = await getKey(d.space);
    if (!key) return null;
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64u(d.iv), additionalData: new TextEncoder().encode(d.space) }, key, b64u(d.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch (_) {
    return null;
  }
}

self.addEventListener('push', (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch (_) {
    /* ignore */
  }
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // the chat is open and in front: the app already shows the message
      if (wins.some((w) => w.visibilityState === 'visible' && w.focused && w.url.startsWith(SCOPE))) return;
      const msg = (await decrypt(d)) || {};
      await self.registration.showNotification(String(msg.t || 'PairChat').slice(0, 60), {
        body: String(msg.b || 'New message').slice(0, 200),
        icon: SCOPE + 'icon-192.png',
        badge: SCOPE + 'icon-192.png',
        tag: typeof d.id === 'string' ? d.id : undefined,
        renotify: true,
        data: { url: SCOPE },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const hit = wins.find((w) => w.url.startsWith(SCOPE));
      if (hit) return hit.focus();
      return self.clients.openWindow(SCOPE);
    })(),
  );
});
