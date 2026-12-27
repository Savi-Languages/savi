import { describe, expect, it } from "vitest";
import {
  ApiClient,
  ApiError,
  BASE_URL_KEY,
  TOKEN_KEY,
  describeError,
  type KeyValueStore,
} from "./api";

class MemoryStorage implements KeyValueStore {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

interface RecordedCall {
  url: string;
  init: RequestInit | undefined;
}

function stubFetch(
  handler: (
    url: string,
    init?: RequestInit,
  ) => { status?: number; json?: unknown } = () => ({}),
) {
  const calls: RecordedCall[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const out = handler(url, init);
    return new Response(JSON.stringify(out.json ?? {}), {
      status: out.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fn, calls };
}

function makeClient(handler?: Parameters<typeof stubFetch>[0]) {
  const storage = new MemoryStorage();
  const { fn, calls } = stubFetch(handler);
  const client = new ApiClient({
    fetchFn: fn,
    storage,
    defaultOrigin: "http://default.local",
  });
  return { client, storage, calls };
}

function headerOf(call: RecordedCall, name: string): string | undefined {
  return (call.init?.headers as Record<string, string> | undefined)?.[name];
}

describe("base URL resolution", () => {
  it("falls back to the default origin when savi.baseUrl is unset", () => {
    const { client } = makeClient();
    expect(client.baseUrl).toBe("http://default.local");
  });

  it("reads savi.baseUrl from storage and strips trailing slashes", () => {
    const { client, storage } = makeClient();
    storage.setItem(BASE_URL_KEY, "https://savi-mac.local:8443/");
    expect(client.baseUrl).toBe("https://savi-mac.local:8443");
  });

  it("setBaseUrl persists; empty clears back to the default", () => {
    const { client } = makeClient();
    client.setBaseUrl("https://savi-mac.local:8443");
    expect(client.baseUrl).toBe("https://savi-mac.local:8443");
    client.setBaseUrl("");
    expect(client.baseUrl).toBe("http://default.local");
  });
});

describe("auth token", () => {
  it("sends Authorization: Bearer when savi.token is set", async () => {
    const { client, storage, calls } = makeClient();
    storage.setItem(TOKEN_KEY, "sekrit");
    await client.getJson("/v2/episodes");
    expect(headerOf(calls[0], "authorization")).toBe("Bearer sekrit");
  });

  it("omits the Authorization header when no token is stored", async () => {
    const { client, calls } = makeClient();
    await client.getJson("/v2/episodes");
    expect(headerOf(calls[0], "authorization")).toBeUndefined();
  });

  it("setToken persists; empty clears", () => {
    const { client } = makeClient();
    client.setToken("abc");
    expect(client.token).toBe("abc");
    client.setToken("");
    expect(client.token).toBe(null);
  });

  it(
    "keeps an account identity separate " + "from the bearer capability",
    async () => {
      const { client, calls } = makeClient();
      client.setToken("lan-token");
      client.setAccountToken("account-jwt");
      await client.getJson("/v2/episodes");
      expect(headerOf(calls[0], "authorization")).toBe("Bearer lan-token");
      expect(headerOf(calls[0], "x-savi-account")).toBe("account-jwt");
    },
  );
});

describe("getJson / postJson", () => {
  it("GETs base + path and parses JSON", async () => {
    const { client, calls } = makeClient(() => ({ json: { hello: "world" } }));
    const out = await client.getJson<{ hello: string }>("/v2/episodes");
    expect(calls[0].url).toBe("http://default.local/v2/episodes");
    expect(calls[0].init?.method ?? "GET").toBe("GET");
    expect(out).toEqual({ hello: "world" });
  });

  it("POSTs a JSON body with content-type", async () => {
    const { client, calls } = makeClient(() => ({ json: { ok: true } }));
    const out = await client.postJson<{ ok: boolean }>("/v2/words/mark-known", {
      lang: "ja",
      lemma: "屋根裏",
    });
    expect(calls[0].url).toBe("http://default.local/v2/words/mark-known");
    expect(calls[0].init?.method).toBe("POST");
    expect(headerOf(calls[0], "content-type")).toBe("application/json");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      lang: "ja",
      lemma: "屋根裏",
    });
    expect(out).toEqual({ ok: true });
  });

  it("throws ApiError with the HTTP status on non-2xx", async () => {
    const { client } = makeClient(() => ({
      status: 401,
      json: { error: "nope" },
    }));
    const err = await client.getJson("/v2/episodes").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(401);
  });
});

describe("audioUrl", () => {
  it(
    "appends the token as a query param (audio elements cannot send " +
      "headers)",
    () => {
      const { client, storage } = makeClient();
      storage.setItem(BASE_URL_KEY, "https://savi-mac.local:8443");
      storage.setItem(TOKEN_KEY, "to/ken+x");
      expect(client.audioUrl("ep1")).toBe(
        "https://savi-mac.local:8443/v2/episodes/ep1/audio?token=to%2Fken%2Bx",
      );
    },
  );

  it("omits the query param when no token is stored", () => {
    const { client } = makeClient();
    expect(client.audioUrl("ep1")).toBe(
      "http://default.local/v2/episodes/ep1/audio",
    );
  });

  it("escapes the episode id", () => {
    const { client } = makeClient();
    expect(client.audioUrl("a b")).toBe(
      "http://default.local/v2/episodes/a%20b/audio",
    );
  });

  it("prefers the media token over the bearer token in the query", () => {
    // The desktop switches the bearer to the account JWT after provisioning
    // daemon trust, but ?token= stays the LAN token — the daemon rejects JWTs
    // in a query string (they'd leak into logs/history).
    const { client } = makeClient();
    client.setToken("account-jwt");
    client.setMediaToken("lan-token");
    expect(client.audioUrl("ep1")).toBe(
      "http://default.local/v2/episodes/ep1/audio?token=lan-token",
    );
    // Bearer requests still carry the JWT.
    expect(client.token).toBe("account-jwt");
    // Clearing the media token falls back to the bearer token.
    client.setMediaToken("");
    expect(client.audioUrl("ep1")).toBe(
      "http://default.local/v2/episodes/ep1/audio?token=account-jwt",
    );
  });
});

describe("recapAudioUrl", () => {
  it(
    "appends the token as a query param (audio elements cannot send " +
      "headers)",
    () => {
      const { client, storage } = makeClient();
      storage.setItem(BASE_URL_KEY, "https://savi-mac.local:8443");
      storage.setItem(TOKEN_KEY, "to/ken+x");
      expect(client.recapAudioUrl("ep1")).toBe(
        "https://savi-mac.local:8443/v2/episodes/ep1/recap/audio" +
          "?token=to%2Fken%2Bx",
      );
    },
  );

  it("omits the query param when no token is stored", () => {
    const { client } = makeClient();
    expect(client.recapAudioUrl("ep1")).toBe(
      "http://default.local/v2/episodes/ep1/recap/audio",
    );
  });

  it("escapes the episode id", () => {
    const { client } = makeClient();
    expect(client.recapAudioUrl("a b")).toBe(
      "http://default.local/v2/episodes/a%20b/recap/audio",
    );
  });
});

describe("takeAudioUrl", () => {
  it("appends the token and escapes both ids", () => {
    const { client, storage } = makeClient();
    storage.setItem(BASE_URL_KEY, "https://savi-mac.local:8443");
    storage.setItem(TOKEN_KEY, "to/ken+x");
    expect(client.takeAudioUrl("My Show/Ep", "take-0001")).toBe(
      "https://savi-mac.local:8443/v2/episodes/My%20Show%2FEp" +
        "/takes/take-0001/audio?token=to%2Fken%2Bx",
    );
  });

  it("omits the query param when no token is stored", () => {
    const { client } = makeClient();
    expect(client.takeAudioUrl("ep1", "take-0002")).toBe(
      "http://default.local/v2/episodes/ep1/takes/take-0002/audio",
    );
  });
});

describe("takes endpoints", () => {
  it("getTakes GETs the takes path with an escaped id", async () => {
    const { client, calls } = makeClient(() => ({
      json: { libraryId: "My Show/Ep", episodeMaxMs: 3000, takes: [] },
    }));
    const out = await client.getTakes("My Show/Ep");
    expect(calls[0].url).toBe(
      "http://default.local/v2/episodes/My%20Show%2FEp/takes",
    );
    expect(calls[0].init?.method ?? "GET").toBe("GET");
    expect(out.libraryId).toBe("My Show/Ep");
  });

  it("selectTakes POSTs order + enabled to the select path", async () => {
    const { client, calls } = makeClient(() => ({
      json: { ok: true, totalLines: 2, keptDurationMs: 4500 },
    }));
    const out = await client.selectTakes("ep1", {
      order: ["take-0002", "take-0001"],
      enabled: { "take-0001": false },
    });
    expect(calls[0].url).toBe(
      "http://default.local/v2/episodes/ep1/takes/select",
    );
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      order: ["take-0002", "take-0001"],
      enabled: { "take-0001": false },
    });
    expect(out).toEqual({ ok: true, totalLines: 2, keptDurationMs: 4500 });
  });

  it("deleteTake issues a DELETE and escapes both ids", async () => {
    const { client, calls } = makeClient(() => ({
      json: { ok: true, totalLines: 1, keptDurationMs: 1500 },
    }));
    await client.deleteTake("My Show/Ep", "take-0001");
    expect(calls[0].url).toBe(
      "http://default.local/v2/episodes/My%20Show%2FEp/takes/take-0001",
    );
    expect(calls[0].init?.method).toBe("DELETE");
  });

  it("surfaces the daemon's 400 (last enabled take) as ApiError", async () => {
    const { client } = makeClient(() => ({
      status: 400,
      json: { error: "at least one" },
    }));
    const err = await client
      .selectTakes("ep1", { enabled: { "take-0001": false } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(400);
  });
});

describe("wordsReport", () => {
  it("GETs /v2/words/{lang}/report and parses the buckets", async () => {
    const summary = {
      lemma: "屋根裏",
      exposures: 4,
      exposureDays: 3,
      lastSeenMs: 1_700_000_000_000,
      graduationCandidate: true,
    };
    const { client, calls } = makeClient(() => ({
      json: { new: [], wordBox: [summary] },
    }));
    const out = await client.wordsReport("ja");
    expect(calls[0].url).toBe("http://default.local/v2/words/ja/report");
    expect(calls[0].init?.method ?? "GET").toBe("GET");
    expect(out).toEqual({ new: [], wordBox: [summary] });
  });

  it("escapes the language code", async () => {
    const { client, calls } = makeClient(() => ({
      json: { new: [], wordBox: [] },
    }));
    await client.wordsReport("a b");
    expect(calls[0].url).toBe("http://default.local/v2/words/a%20b/report");
  });
});

describe("getDict", () => {
  it("GETs the dict path with encoded lang + term", async () => {
    const { client, calls } = makeClient(() => ({
      json: { lang: "ja", term: "猫", entries: [] },
    }));
    const out = await client.getDict("ja-CC", "猫");
    expect(calls[0].url).toBe("http://default.local/v2/dict/ja-CC/%E7%8C%AB");
    expect(out.term).toBe("猫");
  });
});

describe("getAnnotated", () => {
  it("GETs the annotated path with an escaped id", async () => {
    const { client, calls } = makeClient(() => ({
      json: { lang: "ja", lines: [] },
    }));
    const out = await client.getAnnotated("My Show/Ep");
    expect(calls[0].url).toBe(
      "http://default.local/v2/episodes/My%20Show%2FEp/annotated",
    );
    expect(calls[0].init?.method ?? "GET").toBe("GET");
    expect(out.lang).toBe("ja");
  });

  it(
    "surfaces a 400 (no analyzer) as " + "ApiError so the caller can fall back",
    async () => {
      const { client } = makeClient(() => ({
        status: 400,
        json: { error: "no analyzer" },
      }));
      const err = await client.getAnnotated("ep1").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(400);
    },
  );
});

describe("buildRecap", () => {
  it("POSTs an empty options object by default", async () => {
    const { client, calls } = makeClient(() => ({
      json: {
        recapPath: "/lib/ep1.recap.m4a",
        words: ["散歩"],
        durationMs: 12_000,
      },
    }));
    const out = await client.buildRecap("ep1");
    expect(calls[0].url).toBe("http://default.local/v2/episodes/ep1/recap");
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({});
    expect(out).toEqual({
      recapPath: "/lib/ep1.recap.m4a",
      words: ["散歩"],
      durationMs: 12_000,
    });
  });

  it("passes limit/repeat through and escapes the episode id", async () => {
    const { client, calls } = makeClient(() => ({
      json: { recapPath: "p", words: [], durationMs: 0 },
    }));
    await client.buildRecap("a b", { limit: 5, repeat: 2 });
    expect(calls[0].url).toBe("http://default.local/v2/episodes/a%20b/recap");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      limit: 5,
      repeat: 2,
    });
  });

  it(
    "surfaces the daemon's 400 (no " + "recap-worthy words) as ApiError",
    async () => {
      const { client } = makeClient(() => ({
        status: 400,
        json: { error: "empty" },
      }));
      const err = await client.buildRecap("ep1").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(400);
    },
  );
});

describe("typed endpoint helpers", () => {
  it("hit the documented paths", async () => {
    const { client, calls } = makeClient(() => ({
      json: {
        episodes: [],
        flagged: [],
        lemmas: [],
        ok: true,
        new: [],
        wordBox: [],
      },
    }));
    await client.getEpisodes();
    await client.getSidecar("ep1");
    await client.getSynthesis("ep1");
    await client.postHeard({ episodeId: "ep1", lineId: 3, mediaTimeMs: 1234 });
    await client.postFlag({ episodeId: "ep1", lineId: 3 });
    await client.markKnown({ lang: "ja", lemma: "散歩" });
    await client.wordsReport("ja");
    await client.buildRecap("ep1");
    expect(calls.map((c) => c.url)).toEqual([
      "http://default.local/v2/episodes",
      "http://default.local/v2/episodes/ep1",
      "http://default.local/v2/episodes/ep1/synthesis",
      "http://default.local/v2/events/heard",
      "http://default.local/v2/events/flag",
      "http://default.local/v2/words/mark-known",
      "http://default.local/v2/words/ja/report",
      "http://default.local/v2/episodes/ep1/recap",
    ]);
    expect(JSON.parse(String(calls[3].init?.body))).toEqual({
      episodeId: "ep1",
      lineId: 3,
      mediaTimeMs: 1234,
    });
  });
});

describe("storage prefixes", () => {
  it(
    "two clients with distinct prefixes never clobber each other (cloud JWT " +
      "vs daemon LAN token)",
    () => {
      const storage = new MemoryStorage();
      const cloud = new ApiClient({
        storage,
        defaultOrigin: "http://origin.local",
      });
      const daemon = new ApiClient({
        storage,
        defaultOrigin: "http://origin.local",
        storagePrefix: "savi.daemon.",
      });

      cloud.setBaseUrl("https://cloud.example");
      cloud.setToken("jwt");
      daemon.setBaseUrl("http://localhost:4670");
      daemon.setToken("lan-token");

      expect(cloud.baseUrl).toBe("https://cloud.example");
      expect(cloud.token).toBe("jwt");
      expect(daemon.baseUrl).toBe("http://localhost:4670");
      expect(daemon.token).toBe("lan-token");
    },
  );

  it("hasBaseUrl distinguishes configured from origin-fallback", () => {
    const { client } = makeClient();
    expect(client.hasBaseUrl).toBe(false);
    client.setBaseUrl("https://cloud.example");
    expect(client.hasBaseUrl).toBe(true);
    client.setBaseUrl("");
    expect(client.hasBaseUrl).toBe(false);
  });
});

describe("granular request errors", () => {
  it(
    "throws ApiError(0) with the URL " + "when the host is unreachable",
    async () => {
      const storage = new MemoryStorage();
      storage.setItem(BASE_URL_KEY, "https://cloud.example");
      const boom = (() =>
        Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch;
      const client = new ApiClient({
        fetchFn: boom,
        storage,
        defaultOrigin: "http://default.local",
      });
      const err = (await client
        .getJson("/v2/words/ja/report")
        .catch((e) => e)) as ApiError;
      expect(err).toBeInstanceOf(ApiError);
      expect(err.status).toBe(0);
      expect(err.unreachable).toBe(true);
      expect(err.url).toBe("https://cloud.example/v2/words/ja/report");
    },
  );

  it("throws ApiError(status) with the URL on an HTTP error", async () => {
    const { client, storage } = makeClient(() => ({ status: 404 }));
    storage.setItem(BASE_URL_KEY, "https://cloud.example");
    const err = (await client
      .getJson("/v2/episodes")
      .catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(404);
    expect(err.url).toBe("https://cloud.example/v2/episodes");
  });
});

describe("describeError", () => {
  it("names the backend host and the failure kind", () => {
    expect(
      describeError(new ApiError(0, "x", "http://localhost:4670/v2/episodes")),
    ).toMatch(/Couldn't reach.*localhost:4670/);
    expect(
      describeError(new ApiError(404, "x", "https://api.run.app/v2/episodes")),
    ).toMatch(/Not found.*api\.run\.app/);
    expect(describeError(new ApiError(401, "x"))).toMatch(/Not authorized/);
    expect(
      describeError(new ApiError(503, "x", "https://api.run.app/x")),
    ).toMatch(/Server error 503/);
  });

  it("passes through non-ApiError values", () => {
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError("nope")).toBe("nope");
  });
});

// A 5xx the server explained is not a mystery (2026-08-30). Three stale model
// ids once surfaced in the UI as a bare "server error 502" while the server
// was already saying exactly which models were gone.
describe("describeError on an explained 5xx", () => {
  it("shows the server's own explanation instead of the status", () => {
    const e = new ApiError(
      502,
      "HTTP 502 from localhost:8080/v2/ai/chat: no configured model is " +
        "available",
      "http://localhost:8080/v2/ai/chat",
      "no configured model is available",
    );
    const described = describeError(e);
    expect(described).toContain("no configured model is available");
    expect(described).toContain("localhost:8080");
    expect(described).not.toBe("Server error 502 (localhost:8080)");
  });

  it("falls back to the status when the server said nothing", () => {
    const e = new ApiError(500, "HTTP 500", "http://localhost:8080/v2/ai/chat");
    expect(describeError(e)).toBe("Server error 500 (localhost:8080)");
  });

  it("captures the detail off the wire", async () => {
    const { client } = makeClient(() => ({
      status: 502,
      json: { error: "every provider failed: groq (gone): http 404" },
    }));
    await expect(
      client.aiChat({ messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toMatchObject({
      status: 502,
      detail: "every provider failed: groq (gone): http 404",
    });
  });
});

it(
  "never downgrades a receipt-required " + "upload after server rollback",
  async () => {
    const { client, calls } = makeClient(() => ({ status: 404 }));
    await expect(
      client.postHeardText({
        lang: "ja",
        text: "猫",
        eventId: "native-original",
        occurredAtMs: Date.now(),
        requireReceipt: true,
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://default.local/v2/events/heard-once");
    expect(JSON.parse(String(calls[0].init?.body))).not.toHaveProperty(
      "requireReceipt",
    );
  },
);
it("shares only successful lookups in one account and context", async () => {
  let first = true;
  const { client, calls } = makeClient(() => {
    if (first) {
      first = false;
      return { status: 503 };
    }
    return { json: { text: "response", entries: [{}] } };
  });
  client.setToken("dev:a");
  const read = (text = "previous") =>
    client.translate("本", "en", "ja", text, "sentence");
  await expect(read()).rejects.toThrow();
  await Promise.all([read(), read()]);
  await read();
  expect(calls).toHaveLength(2);
  await read("a different episode");
  await client.getDict("ja", "本");
  await client.getDict("ja", "本");
  expect(calls).toHaveLength(4);
  client.setToken("dev:b");
  await read();
  await client.getDict("ja", "本");
  expect(calls).toHaveLength(6);
});
