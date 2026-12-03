// خدمة بسيطة تسمح بتثبيت الموقع كتطبيق. لا تخزّن شيئاً مؤقتاً،
// فكل البيانات تُجلب مباشرة من الخادم دائماً.
self.addEventListener("install", function (e) { self.skipWaiting(); });
self.addEventListener("activate", function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener("fetch", function (e) { e.respondWith(fetch(e.request)); });
