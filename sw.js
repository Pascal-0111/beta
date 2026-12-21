const BASE = new URL(self.registration.scope).pathname;
const RAW = new Set(["sw.js", "vault.json", "app.bin", "app.txt", "apple-touch-icon.png"]);

const getVer = () => new Promise((res) => {
  const o = indexedDB.open("k", 1);
  o.onupgradeneeded = () => o.result.createObjectStore("s");
  o.onerror = () => res(null);
  o.onsuccess = () => {
    try {
      const r = o.result.transaction("s").objectStore("s").get("ver");
      r.onsuccess = () => { o.result.close(); res(r.result || null); };
      r.onerror = () => { o.result.close(); res(null); };
    } catch (e) { res(null); }
  };
});

async function latest() {
  try {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 2500);
    const r = await fetch(BASE + "app.txt", { cache: "no-store", signal: c.signal });
    clearTimeout(t);
    return r.ok ? (await r.text()).trim() : null;
  } catch (e) { return null; }
}

async function serve(req, url) {
  let rel = url.pathname.slice(BASE.length);
  if (RAW.has(rel)) return fetch(req);
  if (rel === "" || rel.endsWith("/")) rel += "index.html";
  const ver = await getVer();
  const ok = ver && await caches.has("app-" + ver);
  if (req.mode === "navigate") {
    if (!ok) return fetch(req);
    const now = await latest();
    if (now && now !== ver) return fetch(req, { cache: "no-store" });
  }
  if (ok) {
    const hit = await (await caches.open("app-" + ver)).match(BASE + rel);
    if (hit) return hit;
  }
  return fetch(req);
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || !url.pathname.startsWith(BASE)) return;
  e.respondWith(serve(e.request, url));
});
