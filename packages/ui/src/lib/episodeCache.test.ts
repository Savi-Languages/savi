// EpisodeCache unit tests against a stubbed CacheStorage (vitest runs in
// node — Request/Response/Headers come from undici globals, no jsdom).

import { describe, expect, it } from "vitest";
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
    [BASE + sidecarPath("ep-1")]: () => new Response("different"),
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
