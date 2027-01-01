const cache = "blackbox-static-v1";
const files = [
  "./",
  "./index.html",
  "./config.js",
  "./styles.css",
  "./app.js",
  "./links.js",
  "./agent.js",
  "./supabase.js",
  "./push.js",
  ...[
    "icon.jpg",
    "agent_glasses.svg",
    "agent_avatar.svg",
    "attach_photo.svg",
    "tab_settings.svg",
    "tab_profile.svg",
    "tab_messages.svg",
    ...Array.from({ length: 6 }, (_, i) => "avatar_" + i + ".png"),
  ].map((x) => "./assets/" + x),
];
const urls = new Set(files.map((f) => new URL(f, self.location.href).href));
self.addEventListener("install", (e) =>
  e.waitUntil(caches.open(cache).then((c) => c.addAll(files))),
);
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (
    req.method !== "GET" ||
    (!urls.has(req.url) &&
      !(req.mode === "navigate" && req.url.startsWith(self.registration.scope)))
  )
    return;
  e.respondWith(
    fetch(req)
      .then(async (res) => {
        if (res.ok && urls.has(req.url))
          await (await caches.open(cache)).put(req, res.clone());
        return res;
      })
      .catch(() => caches.match(req.mode === "navigate" ? "./" : req)),
  );
});
self.addEventListener("push", (e) =>
  e.waitUntil(
    (async () => {
      const data = e.data?.json()?.data;
      if (!data?.chat_id) return;
      if ((await clients.matchAll({ type: "window" })).some((c) => c.focused))
        return;
      await self.registration.showNotification(data.sender_name || "Messages", {
        body: "New message",
        icon: "./assets/icon.jpg",
        tag: data.chat_id,
        data: { chat: data.chat_id },
      });
    })(),
  ),
);
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    clients.openWindow(
      "./?chat=" + encodeURIComponent(e.notification.data.chat),
    ),
  );
});
