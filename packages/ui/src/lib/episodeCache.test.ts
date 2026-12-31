// EpisodeCache unit tests against a stubbed CacheStorage (vitest runs in
// node — Request/Response/Headers come from undici globals, no jsdom).

import { describe, expect, it, vi } from "vitest";
import {
  EPISODE_CACHE_PREFIX,
  EpisodeCache,
  audioPath,
  episodeCacheName,
  episodeIdFromCacheName,
  matchByPathname,
  sidecarPath,
} from "./episodeCache";
import type { Sidecar } from "./types";

// ── Stubbed Cache API ────────────────────────────────────────────────────

interface StoredEntry {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: Uint8Array;
}

function toUrl(request: RequestInfo | URL): string {
  if (typeof request === "string") return request;
  if (request instanceof Request) return request.url;
  return request.toString();
}

class FakeCache {
  readonly entries = new Map<string, StoredEntry>();

  // Real Cache.put consumes the response body; mirror that by buffering.
  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    this.entries.set(toUrl(request), {
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers.entries()],
      body: new Uint8Array(await response.arrayBuffer()),
    });
  }

  // Real Cache.match returns a fresh copy on every call — ours must too,
  // since both the SW and listDownloadedSummaries consume match results.
  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const entry = this.entries.get(toUrl(request));
    if (!entry) return undefined;
    return new Response(entry.body.slice(), {
      status: entry.status,
      statusText: entry.statusText,
      headers: entry.headers,
    });
  }

  async keys(): Promise<Request[]> {
    return [...this.entries.keys()].map((url) => new Request(url));
  }

  async delete(key: RequestInfo | URL) {
    return this.entries.delete(toUrl(key));
  }
}

class FakeCacheStorage {
  readonly store = new Map<string, FakeCache>();

  async open(name: string): Promise<Cache> {
    let cache = this.store.get(name);
    if (!cache) {
      cache = new FakeCache();
      this.store.set(name, cache);
    }
    return cache as unknown as Cache;
  }

  async has(name: string): Promise<boolean> {
    return this.store.has(name);
  }

  async delete(name: string): Promise<boolean> {
    return this.store.delete(name);
  }

  async keys(): Promise<string[]> {
    return [...this.store.keys()];
  }
}

// ── Fixtures ─────────────────────────────────────────────────────────────

const BASE = "https://savi-mac.local:8443";
const AUDIO_BYTES = [1, 2, 3, 4, 5];

const sidecarFixture: Sidecar = {
  title: "Episode One",
  source: "manual",
  lang: "ja",
  spans: [],
  lines: [
    { index: 0, text: "こんにちは", startMs: 0, endMs: 1500, sourceStartMs: 0 },
    {
      index: 1,
      text: "さようなら",
      startMs: 1500,
      endMs: 4200,
      sourceStartMs: 9000,
    },
  ],
};

function sidecarResponse(body: unknown = sidecarFixture): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function audioResponse(): Response {
  return new Response(new Uint8Array(AUDIO_BYTES), {
    status: 200,
    headers: { "content-type": "audio/mp4" },
  });
}

function stubFetch(routes: Record<string, () => Response>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = toUrl(input);
    calls.push({
      url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    });
    const route = routes[url];
    if (!route) throw new TypeError("fetch failed (network)");
    return route();
  }) as typeof fetch;
  return { fetchFn, calls };
}

function makeEpisodeCache(options: {
  cs: FakeCacheStorage | null;
  fetchFn?: typeof fetch;
  baseUrl?: string;
  token?: string | null;
}) {
  return new EpisodeCache({
    cacheStorage: () =>
      options.cs ? (options.cs as unknown as CacheStorage) : null,
    fetchFn:
      options.fetchFn ??
      ((() => Promise.reject(new TypeError("no fetch"))) as typeof fetch),
    getBaseUrl: () => options.baseUrl ?? BASE,
    getToken: () => (options.token === undefined ? "tok-123" : options.token),
  });
}

function happyRoutes(id: string, base = BASE): Record<string, () => Response> {
  return {
    [base + sidecarPath(id)]: () => sidecarResponse(),
    [base + audioPath(id)]: () => audioResponse(),
  };
}

// ── Key helpers ──────────────────────────────────────────────────────────

describe("cache key helpers", () => {
  it("round-trips episode ids through cache names", () => {
    expect(episodeCacheName("ep-1")).toBe("savi-episode-ep-1");
    expect(episodeIdFromCacheName("savi-episode-ep-1")).toBe("ep-1");
    expect(episodeIdFromCacheName("savi-shell-abc")).toBeNull();
    expect(episodeIdFromCacheName("unrelated")).toBeNull();
  });

  it("percent-encodes episode ids in request paths", () => {
    expect(sidecarPath("ep#1")).toBe("/v2/episodes/ep%231");
    expect(audioPath("ep#1")).toBe("/v2/episodes/ep%231/audio");
  });
});

describe("matchByPathname", () => {
  it(
    "matches regardless of origin and " + "query string (the SW lookup)",
    async () => {
      const cache = new FakeCache();
      await cache.put(
        new Request(`${BASE}/v2/episodes/ep-1/audio`),
        audioResponse(),
      );

      // <audio> requests arrive with ?token= and possibly a different origin —
      // pathname matching must still find the token-free key.
      const hit = await matchByPathname(
        cache as unknown as Cache,
        "/v2/episodes/ep-1/audio",
      );
      expect(hit).toBeDefined();
      expect([
        ...new Uint8Array(await (hit as Response).arrayBuffer()),
      ]).toEqual(AUDIO_BYTES);

      const miss = await matchByPathname(
        cache as unknown as Cache,
        "/v2/episodes/ep-2/audio",
      );
      expect(miss).toBeUndefined();
    },
  );

  it(
    "ignores the query on STORED keys " + "too (defensive normalization)",
    async () => {
      const cache = new FakeCache();
      // Should never happen via downloadEpisode, but a tokened key must not
      // hide the entry from pathname lookups.
      await cache.put(
        new Request(`${BASE}/v2/episodes/ep-1/audio?token=LEAKED`),
        audioResponse(),
      );
      const hit = await matchByPathname(
        cache as unknown as Cache,
        "/v2/episodes/ep-1/audio",
      );
      expect(hit).toBeDefined();
    },
  );
});

// ── downloadEpisode ──────────────────────────────────────────────────────

describe("EpisodeCache.downloadEpisode", () => {
  it(
    "fetches sidecar + audio with the " + "Authorization header and no ?token=",
    async () => {
      const cs = new FakeCacheStorage();
      const { fetchFn, calls } = stubFetch(happyRoutes("ep-1"));
      const ec = makeEpisodeCache({ cs, fetchFn });

      await ec.downloadEpisode("ep-1");

      expect(calls.map((c) => c.url)).toEqual([
        `${BASE}/v2/episodes/ep-1`,
        `${BASE}/v2/episodes/ep-1/audio`,
      ]);
      for (const call of calls) {
        expect(call.headers.authorization).toBe("Bearer tok-123");
        expect(call.url).not.toContain("token=");
      }
    },
  );

  it(
    "stores both entries under token-free normalized keys in " +
      "savi-episode-<id>",
    async () => {
      const cs = new FakeCacheStorage();
      const { fetchFn } = stubFetch(happyRoutes("ep-1"));
      await makeEpisodeCache({ cs, fetchFn }).downloadEpisode("ep-1");

      expect([...cs.store.keys()]).toEqual(["savi-episode-ep-1"]);
      const keys = [
        ...(cs.store.get("savi-episode-ep-1") as FakeCache).entries.keys(),
      ].sort();
      expect(keys).toEqual([
        `${BASE}/v2/episodes/ep-1`,
        `${BASE}/v2/episodes/ep-1/audio`,
      ]);
      for (const key of keys) expect(key).not.toContain("token");
    },
  );

  it(
    "round-trips the audio bytes and content type (what the SW " +
      "range-serves)",
    async () => {
      const cs = new FakeCacheStorage();
      const { fetchFn } = stubFetch(happyRoutes("ep-1"));
      const ec = makeEpisodeCache({ cs, fetchFn });
      await ec.downloadEpisode("ep-1");

      const cache = await cs.open(episodeCacheName("ep-1"));
      const audio = await matchByPathname(cache, audioPath("ep-1"));
      expect(audio?.headers.get("content-type")).toBe("audio/mp4");
      expect([
        ...new Uint8Array(await (audio as Response).arrayBuffer()),
      ]).toEqual(AUDIO_BYTES);

      expect(await ec.isDownloaded("ep-1")).toBe(true);
    },
  );

  it("omits the Authorization header when no token is set", async () => {
    const cs = new FakeCacheStorage();
    const { fetchFn, calls } = stubFetch(happyRoutes("ep-1"));
    await makeEpisodeCache({ cs, fetchFn, token: null }).downloadEpisode(
      "ep-1",
    );
    for (const call of calls)
      expect(call.headers.authorization).toBeUndefined();
  });

  it(
    "deletes the partial cache when the " + "audio download fails (HTTP error)",
    async () => {
      const cs = new FakeCacheStorage();
      const { fetchFn } = stubFetch({
        [BASE + sidecarPath("ep-1")]: () => sidecarResponse(),
        [BASE + audioPath("ep-1")]: () => new Response("nope", { status: 404 }),
      });
      const ec = makeEpisodeCache({ cs, fetchFn });

      await expect(ec.downloadEpisode("ep-1")).rejects.toThrow("HTTP 404");
      expect(await cs.has("savi-episode-ep-1")).toBe(false);
      expect(await ec.isDownloaded("ep-1")).toBe(false);
    },
  );

  it(
    "leaves nothing behind when the " + "sidecar fetch rejects (network down)",
    async () => {
      const cs = new FakeCacheStorage();
      const { fetchFn } = stubFetch({}); // every fetch rejects
      const ec = makeEpisodeCache({ cs, fetchFn });

      await expect(ec.downloadEpisode("ep-1")).rejects.toThrow("fetch failed");
      expect(await cs.keys()).toEqual([]);
    },
  );

  it(
    "throws without a Cache API (plain-http context) and reports " +
      "unavailable",
    async () => {
      const ec = makeEpisodeCache({ cs: null });
      expect(ec.available).toBe(false);
      await expect(ec.downloadEpisode("ep-1")).rejects.toThrow(/HTTPS/);
    },
  );
});

// ── isDownloaded / removeDownload / listDownloaded ───────────────────────

describe("EpisodeCache.isDownloaded", () => {
  it("is false for a partial cache (sidecar only)", async () => {
    const cs = new FakeCacheStorage();
    const cache = await cs.open(episodeCacheName("ep-1"));
    await cache.put(new Request(BASE + sidecarPath("ep-1")), sidecarResponse());
    expect(await makeEpisodeCache({ cs }).isDownloaded("ep-1")).toBe(false);
  });

  it(
    "survives a baseUrl origin change " + "after download (pathname matching)",
    async () => {
      const cs = new FakeCacheStorage();
      const { fetchFn } = stubFetch(happyRoutes("ep-1"));
      await makeEpisodeCache({ cs, fetchFn }).downloadEpisode("ep-1");

      const movedOrigin = makeEpisodeCache({
        cs,
        baseUrl: "https://192.168.1.50:8443",
      });
      expect(await movedOrigin.isDownloaded("ep-1")).toBe(true);
    },
  );

  it(
    "handles ids that need percent-encoding " + "consistently end-to-end",
    async () => {
      const cs = new FakeCacheStorage();
      const { fetchFn } = stubFetch(happyRoutes("ep#1"));
      const ec = makeEpisodeCache({ cs, fetchFn });
      await ec.downloadEpisode("ep#1");
      expect(await ec.isDownloaded("ep#1")).toBe(true);
      expect(await cs.has(EPISODE_CACHE_PREFIX + "ep#1")).toBe(true);
    },
  );
});

describe("EpisodeCache.removeDownload", () => {
  it("deletes the whole per-episode cache", async () => {
    const cs = new FakeCacheStorage();
    const { fetchFn } = stubFetch(happyRoutes("ep-1"));
    const ec = makeEpisodeCache({ cs, fetchFn });
    await ec.downloadEpisode("ep-1");

    expect(await ec.removeDownload("ep-1")).toBe(true);
    expect(await ec.isDownloaded("ep-1")).toBe(false);
    expect(await cs.keys()).toEqual([]);
    expect(await ec.removeDownload("ep-1")).toBe(false); // already gone
  });
});

describe("EpisodeCache.listDownloaded", () => {
  it(
    "lists only COMPLETE episode caches, " + "sorted, ignoring foreign caches",
    async () => {
      const cs = new FakeCacheStorage();
      const { fetchFn } = stubFetch({
        ...happyRoutes("ep-b"),
        ...happyRoutes("ep-a"),
      });
      const ec = makeEpisodeCache({ cs, fetchFn });
      await ec.downloadEpisode("ep-b");
      await ec.downloadEpisode("ep-a");

      // Partial episode cache + non-episode caches must not appear.
      const partial = await cs.open(episodeCacheName("ep-partial"));
      await partial.put(
        new Request(BASE + sidecarPath("ep-partial")),
        sidecarResponse(),
      );
      await cs.open("savi-shell-abc123");
      await cs.open("unrelated-cache");

      expect(await ec.listDownloaded()).toEqual(["ep-a", "ep-b"]);
    },
  );

  it("returns [] without a Cache API", async () => {
    expect(await makeEpisodeCache({ cs: null }).listDownloaded()).toEqual([]);
  });
});

describe("EpisodeCache.listDownloadedSummaries", () => {
  it("rebuilds EpisodeSummary rows from cached sidecars", async () => {
    const cs = new FakeCacheStorage();
    const { fetchFn } = stubFetch(happyRoutes("ep-1"));
    const ec = makeEpisodeCache({ cs, fetchFn });
    await ec.downloadEpisode("ep-1");

    expect(await ec.listDownloadedSummaries()).toEqual([
      {
        id: "ep-1",
        title: "Episode One",
        lang: "ja",
        lineCount: 2,
        durationMs: 4200, // last line's endMs, mirroring the daemon
        takeCount: 1, // not cached offline → defaults to 1 (no dashboard chip)
      },
    ]);
  });

  it(
    "uses durationMs 0 for an empty-lines " + "sidecar and skips corrupt ones",
    async () => {
      const cs = new FakeCacheStorage();
      const empty: Sidecar = { ...sidecarFixture, title: "Empty", lines: [] };
      const { fetchFn } = stubFetch({
        [BASE + sidecarPath("ep-empty")]: () => sidecarResponse(empty),
        [BASE + audioPath("ep-empty")]: () => audioResponse(),
      });
      const ec = makeEpisodeCache({ cs, fetchFn });
      await ec.downloadEpisode("ep-empty");

      // Hand-craft a complete-looking cache whose sidecar is unparseable.
      const bad = await cs.open(episodeCacheName("ep-bad"));
      await bad.put(
        new Request(BASE + sidecarPath("ep-bad")),
        new Response("not json", { status: 200 }),
      );
      await bad.put(new Request(BASE + audioPath("ep-bad")), audioResponse());

      const summaries = await ec.listDownloadedSummaries();
      expect(summaries).toEqual([
        {
          id: "ep-empty",
          title: "Empty",
          lang: "ja",
          lineCount: 0,
          durationMs: 0,
          takeCount: 1,
        },
      ]);
    },
  );
});

it("preserves offline playback and metadata if refreshing fails", async () => {
  const cs = new FakeCacheStorage();
  const { fetchFn } = stubFetch(happyRoutes("ep-1"));
  const original = makeEpisodeCache({ cs, fetchFn });
  await original.downloadEpisode("ep-1");
  const cache = await cs.open(episodeCacheName("ep-1"));
  const before = await matchByPathname(cache, sidecarPath("ep-1"));
  const saved = await before?.text();
  const failed = stubFetch({
    [BASE + sidecarPath("ep-1")]: () => new Response("different"),
    [BASE + audioPath("ep-1")]: () => new Response("offline", { status: 503 }),
  });
  const retry = makeEpisodeCache({ cs, fetchFn: failed.fetchFn });
  await expect(retry.downloadEpisode("ep-1")).rejects.toThrow("HTTP 503");
  expect(await original.isDownloaded("ep-1")).toBe(true);
  const put = cache.put.bind(cache);
  cache.put = async (key, response) => {
    if (toUrl(key).endsWith("/audio")) throw Error("quota");
    return put(key, response);
  };
  const changed = stubFetch({
    ...happyRoutes("ep-1"),
    [BASE + sidecarPath("ep-1")]: () =>
      sidecarResponse({ ...sidecarFixture, title: "Updated" }),
  });
  const full = makeEpisodeCache({ cs, fetchFn: changed.fetchFn });
  await expect(full.downloadEpisode("ep-1")).rejects.toThrow("quota");
  const after = await matchByPathname(cache, sidecarPath("ep-1"));
  expect(await after?.text()).toBe(saved);
  expect(await original.isDownloaded("ep-1")).toBe(true);
});

it("keeps the capture id and refuses to open an incomplete copy", async () => {
  const cs = new FakeCacheStorage();
  const { fetchFn } = stubFetch(happyRoutes("ep-1"));
  const ec = makeEpisodeCache({ cs, fetchFn });
  await ec.downloadEpisode("ep-1", "one/日本");
  expect((await ec.listDownloadedSummaries())[0].captureId).toBe("one/日本");
  expect(await (await ec.saved("ep-1", "sidecar")).json()).toEqual(
    sidecarFixture,
  );
  await ec.removeDownload("ep-1");
  await expect(ec.saved("ep-1", "audio")).rejects.toThrow(/unavailable/);
});

describe("publishing a replacement recording", () => {
  const id = "show/one";
  const next = {
    [BASE + sidecarPath(id)]: () =>
      sidecarResponse({ ...sidecarFixture, title: "New" }),
    [BASE + audioPath(id)]: () => new Response(new Uint8Array([9, 8])),
  };
  async function setup() {
    const cs = new FakeCacheStorage();
    const { fetchFn } = stubFetch(happyRoutes(id));
    await makeEpisodeCache({ cs, fetchFn }).downloadEpisode(id, "A", 1);
    return { cs, cache: await cs.open(episodeCacheName(id)) };
  }
  async function saved(cs: FakeCacheStorage) {
    const fresh = makeEpisodeCache({ cs });
    const audio = await fresh.saved(id, "audio");
    const [row] = await fresh.listDownloadedSummaries();
    return [
      row.captureId,
      row.createdAtMs,
      row.title,
      [...new Uint8Array(await audio.arrayBuffer())],
    ];
  }
  const original = ["A", 1, "Episode One", AUDIO_BYTES];

  it("exposes only the old pair until new audio is committed", async () => {
    const { cs, cache } = await setup();
    const put = cache.put.bind(cache);
    let during: unknown;
    cache.put = async (key, response) => {
      if (toUrl(key).endsWith("/audio")) during = await saved(cs);
      return put(key, response);
    };
    const ec = makeEpisodeCache({ cs, fetchFn: stubFetch(next).fetchFn });
    await ec.downloadEpisode(id, "B", 2);
    expect(during).toEqual(original);
    expect(await saved(cs)).toEqual(["B", 2, "New", [9, 8]]);
    expect(await cache.keys()).toHaveLength(2);
    for (const key of await cache.keys())
      expect(new URL(key.url).search).toBe("");
  });

  it("rolls back staged audio when publishing metadata fails", async () => {
    const { cs, cache } = await setup();
    const put = cache.put.bind(cache);
    cache.put = async (key, response) => {
      if (toUrl(key).endsWith(sidecarPath(id))) throw Error("metadata quota");
      return put(key, response);
    };
    const ec = makeEpisodeCache({ cs, fetchFn: stubFetch(next).fetchFn });
    await expect(ec.downloadEpisode(id)).rejects.toThrow("metadata quota");
    expect(await saved(cs)).toEqual(original);
    expect(await cache.keys()).toHaveLength(2);
  });

  it.each([
    () => new Response("incomplete"),
    () => sidecarResponse({ lines: "wrong" }),
    () => new Response(null, { status: 204 }),
  ])(
    "rejects an unusable new transcript before replacing a pair",
    async (bad) => {
      const { cs } = await setup();
      const { fetchFn } = stubFetch({ ...next, [BASE + sidecarPath(id)]: bad });
      const ec = makeEpisodeCache({ cs, fetchFn });
      await expect(ec.downloadEpisode(id)).rejects.toThrow();
      expect(await saved(cs)).toEqual(original);
    },
  );

  it("protects another capture at a reused recording path", async () => {
    const { cs } = await setup();
    const ec = makeEpisodeCache({ cs });
    await expect(ec.saved(id, "sidecar", "B")).rejects.toThrow(/unavailable/);
    await expect(ec.saved(id, "audio", "B")).rejects.toThrow(/unavailable/);
    await expect(ec.removeDownload(id, "B")).rejects.toThrow(/changed/);
    expect(await saved(cs)).toEqual(original);
    expect((await ec.saved(id, "audio", "A")).status).toBe(200);
  });

  it("discards a zero-byte stream without a length header", async () => {
    const { cs } = await setup();
    const { fetchFn } = stubFetch({
      ...next,
      [BASE + audioPath(id)]: () => new Response(""),
    });
    const ec = makeEpisodeCache({ cs, fetchFn });
    await expect(ec.downloadEpisode(id, "B")).rejects.toThrow(/empty/);
    expect(await saved(cs)).toEqual(original);
  });

  it("preserves the old pair if disconnected while staging", async () => {
    const { cs, cache } = await setup();
    const options = { cs, fetchFn: stubFetch(next).fetchFn, token: "one" };
    const put = cache.put.bind(cache);
    cache.put = async (key, response) => {
      await put(key, response);
      options.token = "two";
    };
    const ec = makeEpisodeCache(options);
    await expect(ec.downloadEpisode(id, "B")).rejects.toThrow(/changed/);
    expect(await saved(cs)).toEqual(original);
    expect(await cache.keys()).toHaveLength(2);
  });

  it("serializes overlapping saves and stale removals", async () => {
    const { cs, cache } = await setup();
    const first = makeEpisodeCache({ cs, fetchFn: stubFetch(next).fetchFn });
    const second = makeEpisodeCache({
      cs,
      fetchFn: stubFetch(happyRoutes(id)).fetchFn,
    });
    const results = await Promise.allSettled([
      first.downloadEpisode(id, "B", 2),
      second.downloadEpisode(id, "C", 3),
      first.removeDownload(id, "B"),
    ]);
    expect(results.map((r) => r.status)).toEqual([
      "fulfilled",
      "fulfilled",
      "rejected",
    ]);
    expect(await saved(cs)).toEqual(["C", 3, "Episode One", AUDIO_BYTES]);
    expect(await cache.keys()).toHaveLength(2);
  });

  it("checks the selected revision after waiting for a refresh", async () => {
    const { cs } = await setup();
    const ec = makeEpisodeCache({ cs, fetchFn: stubFetch(next).fetchFn });
    const otherTab = makeEpisodeCache({ cs });
    const results = await Promise.allSettled([
      ec.downloadEpisode(id, "A", 2),
      otherTab.removeDownload(id, "A", 1),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    await expect(otherTab.removeDownload(id, "A", null)).rejects.toThrow(
      /changed/,
    );
    expect(await saved(cs)).toEqual(["A", 2, "New", [9, 8]]);
    expect(await otherTab.removeDownload(id, "A", 2)).toBe(true);
    expect(await ec.listDownloaded()).toEqual([]);
  });

  it("reads earlier copies without a capture header", async () => {
    const cs = new FakeCacheStorage();
    const { fetchFn } = stubFetch(happyRoutes(id));
    const ec = makeEpisodeCache({ cs, fetchFn });
    await ec.downloadEpisode(id);
    expect((await ec.saved(id, "audio", "A")).status).toBe(200);
    expect(await ec.removeDownload(id, "A", null)).toBe(true);
  });

  it("serves only committed, matching pairs through the worker", async () => {
    const { cs, cache } = await setup();
    type Event = {
      request: Request;
      clientId: string;
      respondWith(value: Promise<Response>): void;
    };
    let handle!: (event: Event) => void;
    vi.stubGlobal("__SW_VERSION__", "synthetic");
    vi.stubGlobal("self", {
      caches: cs,
      clients: {
        async get(client: string) {
          return {
            postMessage(_msg: unknown, [port]: MessagePort[]) {
              port.postMessage({ owner: client });
              port.close();
            },
          };
        },
      },
      addEventListener(type: string, listener: typeof handle) {
        if (type === "fetch") handle = listener;
      },
    });
    const network = vi.fn(async () => new Response("network"));
    vi.stubGlobal("fetch", network);
    const get = (path: string, init?: RequestInit, clientId = "") => {
      let result: Promise<Response> | undefined;
      handle({
        clientId,
        request: new Request(BASE + path, init),
        respondWith(value) {
          result = value;
        },
      });
      return result;
    };
    const sidecar = sidecarPath(id);
    const audio = audioPath(id);
    try {
      await import("../sw");
      for (const path of [sidecar, audio]) {
        expect(get(path + "?original=1")).toBeUndefined();
        expect(get(path, { cache: "reload" })).toBeUndefined();
      }
      const full = await get(audio);
      expect(full?.status).toBe(200);
      expect([...new Uint8Array(await full!.arrayBuffer())]).toEqual(
        AUDIO_BYTES,
      );
      const ec = makeEpisodeCache({ cs, fetchFn: stubFetch(next).fetchFn });
      await ec.downloadEpisode(id, "B", 2);
      const part = await get(audio + "?capture=B", {
        headers: { range: "bytes=1-1" },
      });
      expect(part?.status).toBe(206);
      expect(part?.headers.get("content-range")).toBe("bytes 1-1/2");
      expect([...new Uint8Array(await part!.arrayBuffer())]).toEqual([8]);
      expect(
        (await get(audio, { headers: { range: "bytes=4-" } }))?.status,
      ).toBe(416);
      expect(await (await get(sidecar + "?capture=B"))?.json()).toMatchObject({
        title: "New",
      });
      expect(network).not.toHaveBeenCalled();
      for (const path of [sidecar, audio]) {
        expect(await (await get(path + "?capture=A"))?.text()).toBe("network");
      }
      const staged = (await cache.keys()).find((k) =>
        k.url.endsWith("/audio"),
      )!;
      await cache.delete(staged);
      expect(await (await get(sidecar))?.text()).toBe("network");
      await cache.put(staged, audioResponse());
      await cache.delete(BASE + sidecar);
      expect(await (await get(audio))?.text()).toBe("network");
      expect(network).toHaveBeenCalledTimes(4);
      const tagged = new EpisodeCache({
        cacheStorage: () => cs as unknown as CacheStorage,
        getBaseUrl: () => BASE,
        getToken: () => null,
        fetchFn: stubFetch(next).fetchFn,
        searchOwner: () => "owner-a",
      });
      await tagged.downloadEpisode(id, "B", 2);
      for (const path of [sidecar, audio]) {
        const request = (who: string) => get(path + "?capture=B", {}, who);
        expect(await (await request("owner-b"))?.text()).toBe("network");
        expect(await (await request(""))?.text()).toBe("network");
        expect(await (await request("owner-a"))?.text()).not.toBe("network");
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it("limits downloaded search results to their owner", async () => {
  const storage = new FakeCacheStorage() as unknown as CacheStorage;
  let owner: string | undefined = "a";
  const { fetchFn } = stubFetch(happyRoutes("lesson"));
  const cache = new EpisodeCache({
    cacheStorage: () => storage,
    getBaseUrl: () => BASE,
    getToken: () => null,
    fetchFn,
    searchOwner: () => owner,
  });
  await cache.downloadEpisode("lesson", "original");
  expect(await cache.listDownloadedSummaries(true)).toHaveLength(1);
  await expect(cache.searchPair("lesson", "wrong")).rejects.toThrow();
  owner = "b";
  expect(await cache.listDownloadedSummaries(true)).toEqual([]);
  await expect(cache.searchPair("lesson", "original")).rejects.toThrow();
  await expect(cache.saved("lesson", "sidecar", "original")).rejects.toThrow();
  await expect(cache.saved("lesson", "audio", "original")).rejects.toThrow();
  expect(await cache.listDownloadedSummaries()).toEqual([]);
  owner = "a";
  expect((await cache.saved("lesson", "sidecar", "original")).ok).toBe(true);
  expect(await cache.listDownloadedSummaries(true)).toHaveLength(1);
  expect(await cache.removeDownload("lesson", "original")).toBe(true);
  owner = undefined;
  await cache.downloadEpisode("lesson", "original");
  owner = "a";
  expect(await cache.listDownloadedSummaries(true)).toEqual([]);
  expect(await cache.listDownloadedSummaries()).toHaveLength(1);
});

it("does not replace or remove another profile's download", async () => {
  const storage = new FakeCacheStorage() as unknown as CacheStorage;
  let owner = "a";
  const cache = new EpisodeCache({
    cacheStorage: () => storage,
    getBaseUrl: () => BASE,
    getToken: () => null,
    fetchFn: stubFetch(happyRoutes("shared")).fetchFn,
    searchOwner: () => owner,
  });
  await cache.downloadEpisode("shared", "capture");
  owner = "b";
  await expect(cache.downloadEpisode("shared", "other")).rejects.toThrow();
  await expect(cache.removeDownload("shared", "capture")).rejects.toThrow();
  await expect(cache.removeDownload("shared")).rejects.toThrow();
  owner = "a";
  expect(await cache.isDownloaded("shared")).toBe(true);
  const read = vi.spyOn(Response.prototype, "json");
  read.mockImplementationOnce(async () => {
    owner = "b";
    return { title: "Foreign", lines: [], lang: "ja" };
  });
  try {
    expect(await cache.listDownloadedSummaries()).toEqual([]);
  } finally {
    read.mockRestore();
  }
});

it("pins listing to the starting owner through a switch back", async () => {
  const storage = new FakeCacheStorage();
  let owner = "b";
  const cache = new EpisodeCache({
    cacheStorage: () => storage as unknown as CacheStorage,
    getBaseUrl: () => BASE,
    getToken: () => null,
    fetchFn: stubFetch({
      ...happyRoutes("first"),
      ...happyRoutes("second"),
    }).fetchFn,
    searchOwner: () => owner,
  });
  await cache.downloadEpisode("first");
  owner = "a";
  await cache.downloadEpisode("second");
  const keys = storage.keys.bind(storage);
  const has = storage.has.bind(storage);
  storage.keys = async () => {
    owner = "b";
    return keys();
  };
  storage.has = async (name) => {
    if (name === episodeCacheName("second")) owner = "a";
    return has(name);
  };
  expect(await cache.listDownloaded()).toEqual(["second"]);
  for (const search of [false, true]) {
    owner = "a";
    const rows = await cache.listDownloadedSummaries(search);
    expect(rows.map((row) => row.id)).toEqual(["second"]);
  }
});

it("replaces a worker that checks Drive but not download owners", async () => {
  vi.resetModules();
  const skipWaiting = vi.fn(async () => undefined);
  let install!: (e: { waitUntil(job: Promise<void>): void }) => void;
  let modern = false;
  vi.stubGlobal("__SW_VERSION__", "synthetic");
  vi.stubGlobal("__PRECACHE_MANIFEST__", []);
  vi.stubGlobal("self", {
    skipWaiting,
    caches: { open: async () => ({ addAll: async () => undefined }) },
    registration: {
      active: {
        postMessage({ type }: { type: string }, [port]: MessagePort[]) {
          port.postMessage(modern || type === "DRIVE_AUDIO_SCOPE" ? type : "");
          port.close();
        },
      },
    },
    addEventListener(type: string, handle: typeof install) {
      if (type === "install") install = handle;
    },
  });
  try {
    await import("../sw");
    const run = () => {
      let done!: Promise<void>;
      install({ waitUntil: (job) => (done = job) });
      return done;
    };
    await run();
    expect(skipWaiting).toHaveBeenCalledOnce();
    modern = true;
    await run();
    expect(skipWaiting).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});
