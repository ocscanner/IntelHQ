// IntelHQ moved to hq.ocscanner.media. This replaces the old offline cache at this address:
// it deletes the old app's cached pages and removes itself, so phones stop showing the old
// copy and load the "moved" page instead. Saved work (localStorage) is not touched, and
// neither are caches of other sites on ocscanner.github.io.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('inthq-')).map(k => caches.delete(k)));
    await self.registration.unregister();
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    await Promise.all(wins.filter(w => new URL(w.url).pathname.startsWith('/IntelHQ/')).map(w => w.navigate(w.url).catch(() => {})));
  })());
});
