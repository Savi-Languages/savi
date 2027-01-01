import { makeClient } from "./api.testFixtures";
import { describe, expect, it } from "vitest";
import { ApiClient, ApiError, BASE_URL_KEY, TOKEN_KEY } from "./api";
import { MemoryStorage } from "./api.testFixtures";

it("includes review-only words on request", async () => {
  const { client, calls } = makeClient();
  await client.wordsBuckets("ja");
  await client.wordsBuckets("ja", true);
  expect(calls.map((c) => c.url)).toEqual([
    "http://default.local/v2/words/ja/buckets",
    "http://default.local/v2/words/ja/buckets?review=true",
  ]);
});

it("keeps stale native responses out of import checks", async () => {
  const { client, calls } = makeClient();
  await client.wordsBuckets("ja");
  await client.wordsBuckets("ja", true);
  await client.wordsList("ja", {});
  await client.wordsList("ja", { bucket: "known" }, true);
  expect(calls.map((c) => c.init?.cache)).toEqual([
    undefined,
    "no-store",
    undefined,
    "no-store",
  ]);
});

it("rejects an offline response during a fresh word lookup", async () => {
  const client = new ApiClient({
    storage: new MemoryStorage(),
    defaultOrigin: "http://default.local",
    fetchFn: async () =>
      new Response('{"buckets":{}}', { headers: { "x-savi-offline": "1" } }),
  });
  await expect(client.wordsBuckets("ja")).resolves.toEqual({ buckets: {} });
  await expect(client.wordsBuckets("ja", true)).rejects.toThrow(/Reconnect/);
});

it("marks only offline engagement responses as cached", async () => {
  let offline = true;
  const client = new ApiClient({
    storage: new MemoryStorage(),
    defaultOrigin: "http://default.local",
    fetchFn: async () =>
      new Response('{"buckets":[]}', {
        headers: offline ? { "x-savi-offline": "1" } : {},
      }),
  });
  const params = { fromMs: 0, toMs: 900000 };
  expect((await client.engagementStats(params)).offline).toBe(true);
  offline = false;
  expect((await client.engagementStats(params)).offline).toBeUndefined();
});

it("passes the engagement signal only to the transport", async () => {
  const { client, calls } = makeClient();
  const { signal } = new AbortController();
  const params = { lang: "ja-JP", fromMs: 0, toMs: 900000, bucketMs: 60000 };
  await client.engagementStats(params);
  await client.engagementStats({ ...params, signal });
  const url =
    "http://default.local/v2/stats/engagement?" +
    "fromMs=0&toMs=900000&lang=ja-JP&bucketMs=60000";
  expect(calls.map((c) => c.url)).toEqual([url, url]);
  expect(calls[0].init?.signal).toBeUndefined();
  expect(calls[1].init?.signal).toBe(signal);
});

it("requests reading counts only for a calendar", async () => {
  const { client, calls } = makeClient();
  await client.engagementStats({
    fromMs: 0,
    toMs: 900000,
    includeReading: true,
  });
  expect(new URL(calls[0].url).searchParams.get("includeReading")).toBe("true");
});

it("passes a capture hint only for ordinary sidecar reads", async () => {
  const { client, calls } = makeClient();
  await client.getSidecar("ep1", false, "one/a&b");
  await client.getSidecar("ep1", true, "one/a&b");
  expect(calls.map((c) => new URL(c.url).search)).toEqual([
    "?capture=one%2Fa%26b",
    "?original=1",
  ]);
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
