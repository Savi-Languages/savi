import { makeClient, headerOf, MemoryStorage } from "./api.testFixtures";
import { describe, expect, it } from "vitest";
import {
  ApiClient,
  ApiError,
  BASE_URL_KEY,
  TOKEN_KEY,
  describeError,
} from "./api";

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
