const BASE = new URL(self.registration.scope).pathname;
const RAW = new Set(["sw.js", "vault.json", "app.bin", "app.txt"]);

const idb = (mode, fn) => new Promise((res, rej) => {
  const o = indexedDB.open("k", 1);
  o.onupgradeneeded = () => o.result.createObjectStore("s");
  o.onerror = () => rej(o.error);
  o.onsuccess = () => {
    const t = o.result.transaction("s", mode), s = t.objectStore("s"), r = fn(s);
    t.oncomplete = () => { o.result.close(); res(r && r.result); };
    t.onerror = () => rej(t.error);
  };
});
const get = (k) => idb("readonly", (s) => s.get(k));
const set = (k, v) => idb("readwrite", (s) => s.put(v, k));
const del = (k) => idb("readwrite", (s) => s.delete(k));

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function open(bin, key) {
  const v = new DataView(bin), n = v.getUint32(0);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(bin, 4, n)));
  const epk = await crypto.subtle.importKey("raw", b64(head.e), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: epk }, key, 256);
  const hk = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  const ak = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: b64(head.e), info: new TextEncoder().encode("v1") }, hk, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(head.i) }, ak, new Uint8Array(bin, 4 + n));
  const txt = await new Response(new Blob([pt]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  return JSON.parse(txt);
}

let running = null;
function sync(force) {
  if (!running) running = doSync(force).finally(() => { running = null; });
  return running;
}
async function doSync(force) {
  const key = await get("key");
  if (!key) return false;
  const cur = await get("ver");
  let ver = cur;
  try {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 2500);
    const r = await fetch(BASE + "app.txt", { cache: "no-store", signal: c.signal });
    clearTimeout(t);
    if (r.ok) ver = (await r.text()).trim();
  } catch (e) {}
  if (!ver) return false;
  if (!force && ver === cur && await caches.has("app-" + ver)) return true;
  const bin = await (await fetch(BASE + "app.bin?" + ver, { cache: "no-store" })).arrayBuffer();
  let files;
  try { files = await open(bin, key); } catch (e) { await del("key"); await del("ver"); return false; }
  const cache = await caches.open("app-" + ver);
  await Promise.all(Object.entries(files).map(([p, f]) => cache.put(BASE + p, new Response(f.b ? b64(f.d) : f.d, { headers: { "content-type": f.t } }))));
  await set("ver", ver);
  for (const k of await caches.keys()) if (k.startsWith("app-") && k !== "app-" + ver) await caches.delete(k);
  return true;
}

async function serve(req, url) {
  let rel = url.pathname.slice(BASE.length);
  if (RAW.has(rel)) return fetch(req);
  if (rel === "" || rel.endsWith("/")) rel += "index.html";
  if (req.mode === "navigate") { try { await sync(); } catch (e) {} }
  const ver = await get("ver").catch(() => null);
  if (ver && await get("key").catch(() => null)) {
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
self.addEventListener("message", (e) => {
  if (e.data === "sync") e.waitUntil(sync(true).then((ok) => e.source && e.source.postMessage(ok ? "ok" : "fail"), () => e.source && e.source.postMessage("fail")));
});
