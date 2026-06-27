// Throwaway smoke test: load the BUILT dist/sw.js in node with stubbed SW
// globals and drive install/activate/fetch events through it. Not part of
// the committed test suite (which must not depend on build artifacts) —
// run manually: node sw-smoke.mjs
import { readFileSync } from "node:fs";

const ORIGIN = "https://savi-mac.local:8443";

class FakeCache {
  entries = new Map();
  async put(req, res) {
    const url = typeof req === "string" ? new URL(req, ORIGIN).toString() : req.url;
    this.entries.set(url, {
      status: res.status,
      headers: [...res.headers.entries()],
      body: new Uint8Array(await res.arrayBuffer()),
    });
  }
  async match(req) {
    const url = typeof req === "string" ? new URL(req, ORIGIN).toString() : req.url;
    const e = this.entries.get(url);
    if (!e) return undefined;
    return new Response(e.body.slice(), { status: e.status, headers: e.headers });
  }
  async keys() {
    return [...this.entries.keys()].map((u) => new Request(u));
  }
  async addAll(reqs) {
    for (const r of reqs) {
      const res = await fetch(r);
      if (!res.ok) throw new Error(`addAll failed: ${r.url}`);
      await this.put(r, res);
    }
  }
}
class FakeCacheStorage {
  store = new Map();
  async open(n) {
    if (!this.store.has(n)) this.store.set(n, new FakeCache());
    return this.store.get(n);
  }
  async has(n) {
    return this.store.has(n);
  }
  async delete(n) {
    return this.store.delete(n);
  }
  async keys() {
    return [...this.store.keys()];
  }
}

// Browsers resolve relative Request URLs against the SW script's URL; node's
// undici has no base URL, so emulate that resolution in the harness.
const NativeRequest = globalThis.Request;
globalThis.Request = class extends NativeRequest {
  constructor(input, init) {
    super(typeof input === "string" ? new URL(input, ORIGIN).toString() : input, init);
  }
};

const listeners = new Map();
const cachesStub = new FakeCacheStorage();
const fetchLog = [];

const realFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input.url;
  fetchLog.push(url);
  const path = new URL(url).pathname;
  if (path === "/" ) return new Response("<html>shell</html>", { status: 200, headers: { "content-type": "text/html" } });
  if (path.startsWith("/assets/")) return new Response("asset", { status: 200 });
  if (path === "/manifest.json" || path === "/icon.svg") return new Response("{}", { status: 200 });
  throw new TypeError("offline: " + url);
};

const swGlobal = {
  caches: cachesStub,
  location: { origin: ORIGIN },
  clients: { claim: async () => {} },
  skipWaiting: async () => { swGlobal.skipped = true; },
  addEventListener: (type, fn) => {
    listeners.set(type, [...(listeners.get(type) ?? []), fn]);
  },
};
globalThis.self = new Proxy(swGlobal, { get: (t, k) => t[k] });

// ── load the real artifact ───────────────────────────────────────────────
const code = readFileSync(new URL("./dist/sw.js", import.meta.url), "utf8");
(0, eval)(code);

const fire = async (type, event) => {
  for (const fn of listeners.get(type) ?? []) fn(event);
  await event.done;
};
const extendable = () => {
  let done = Promise.resolve();
  return { get done() { return done; }, waitUntil(p) { done = p; } };
};
const fetchEvent = (request) => {
  const e = extendable();
  e.request = request;
  e.response = null;
  e.respondWith = (r) => { e.response = Promise.resolve(r); };
  return e;
};

let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? "ok " : "FAIL"} ${name}`);
  if (!cond) failures++;
};

// 1. install precaches the shell
await fire("install", extendable());
const shellNames = (await cachesStub.keys()).filter((n) => n.startsWith("savi-shell-"));
check("install creates one shell cache", shellNames.length === 1);
const shell = await cachesStub.open(shellNames[0]);
check("shell precache includes '/' and hashed assets (5 urls)", shell.entries.size === 5);

// 2. activate drops stale shells, keeps episode caches
await cachesStub.open("savi-shell-stale123");
const epCache = await cachesStub.open("savi-episode-ep1");
await fire("activate", extendable());
check("activate deletes stale shell cache", !(await cachesStub.has("savi-shell-stale123")));
check("activate keeps episode caches", await cachesStub.has("savi-episode-ep1"));

// 3. downloaded audio served from cache with Range support (token stripped)
const audioBytes = new Uint8Array(100).map((_, i) => i);
await epCache.put(
  new Request(`${ORIGIN}/api/episodes/ep1/audio`),
  new Response(audioBytes.slice(), { status: 200, headers: { "content-type": "audio/mp4" } }),
);
await epCache.put(
  new Request(`${ORIGIN}/api/episodes/ep1`),
  new Response(JSON.stringify({ title: "t", lines: [] }), { status: 200, headers: { "content-type": "application/json" } }),
);

let e = fetchEvent(new Request(`${ORIGIN}/api/episodes/ep1/audio?token=SECRET`, { headers: { range: "bytes=10-19" } }));
await fire("fetch", e);
let res = await e.response;
check("ranged audio (with ?token=) hits cache as 206", res?.status === 206);
check("content-range correct", res?.headers.get("content-range") === "bytes 10-19/100");
const got = res ? [...new Uint8Array(await res.arrayBuffer())] : [];
check("sliced bytes correct", got.length === 10 && got[0] === 10 && got[9] === 19);

e = fetchEvent(new Request(`${ORIGIN}/api/episodes/ep1/audio?token=SECRET`));
await fire("fetch", e);
res = await e.response;
check("unranged audio served 200 full from cache", res?.status === 200 && res?.headers.get("content-length") === "100");

e = fetchEvent(new Request(`${ORIGIN}/api/episodes/ep1/audio`, { headers: { range: "bytes=50-" } }));
await fire("fetch", e);
res = await e.response;
check("open-ended range bytes=50- → 206 of 50", res?.status === 206 && res?.headers.get("content-length") === "50");

// 4. offline sidecar fallback for downloaded episode
e = fetchEvent(new Request(`${ORIGIN}/api/episodes/ep1`));
await fire("fetch", e);
res = await e.response;
check("offline sidecar request falls back to cache", res?.status === 200 && (await res.json()).title === "t");

// 5. non-downloaded audio passes through to network (and fails offline)
e = fetchEvent(new Request(`${ORIGIN}/api/episodes/other/audio?token=SECRET`, { headers: { range: "bytes=0-1" } }));
await fire("fetch", e);
let threw = false;
try { await e.response; } catch { threw = true; }
check("non-downloaded audio → network passthrough (rejects offline)", threw);

// 6. POSTs are never intercepted
e = fetchEvent(new Request(`${ORIGIN}/api/events/heard`, { method: "POST", body: "{}" }));
await fire("fetch", e);
check("POST not intercepted (no respondWith)", e.response === null);

// 7. navigation offline → cached shell
e = fetchEvent(new Request(`${ORIGIN}/`, { headers: {} }));
Object.defineProperty(e.request, "mode", { value: "navigate" });
const offlineFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new TypeError("offline"); };
await fire("fetch", e);
res = await e.response;
check("offline navigation served from shell cache", res?.status === 200 && (await res.text()).includes("shell"));
globalThis.fetch = offlineFetch;

// 8. SKIP_WAITING message
for (const fn of listeners.get("message") ?? []) fn({ data: { type: "SKIP_WAITING" } });
await new Promise((r) => setTimeout(r, 0));
check("SKIP_WAITING triggers skipWaiting()", swGlobal.skipped === true);

globalThis.fetch = realFetch;
console.log(failures === 0 ? "\nALL SMOKE CHECKS PASSED" : `\n${failures} CHECKS FAILED`);
process.exit(failures === 0 ? 0 : 1);
