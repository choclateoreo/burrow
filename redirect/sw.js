// Retires the service worker of the old address. Saved chats and files are left alone.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.registration.unregister()));
