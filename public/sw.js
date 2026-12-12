// Minimal service worker: it makes SnapNotes installable as an app.
// It does not save anything, so students always get the newest version of the site.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return; // uploads and sign-in go straight to the server
  event.respondWith(fetch(event.request));
});
