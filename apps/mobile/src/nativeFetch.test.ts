import { beforeEach, expect, it, vi } from "vitest";
const data = vi.hoisted(() => new Map<string, string>());
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn(async ({ key }) => ({ value: data.get(key) ?? null })),
    set: vi.fn(async ({ key, value }) => {
      data.set(key, value);
    }),
    remove: vi.fn(async ({ key }) => {
      data.delete(key);
    }),
    keys: vi.fn(async () => ({ keys: [...data.keys()] })),
  },
}));
import { cachedNativeFetch } from "./nativeFetch";
beforeEach(() => data.clear());
const request = (owner = "alice", method = "GET") =>
  new Request("https://savi.example/v2/watch-review", {
    method,
    headers: { authorization: `Bearer dev:${owner}` },
  });
it(
  "partitions offline responses and refuses auth fallback or fake " +
    "successful writes",
  async () => {
    const transport = vi
      .fn()
      .mockResolvedValue(Response.json({ items: ["a"] }));
    const fetch = cachedNativeFetch(transport);
    await fetch(request());
    transport.mockRejectedValue(Error("offline"));
    expect(await (await fetch(request())).json()).toEqual({ items: ["a"] });
    await expect(fetch(request("bob"))).rejects.toThrow("offline");
    await expect(fetch(request("alice", "PUT"))).rejects.toThrow("offline");
    transport.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await fetch(request())).status).toBe(401);
  },
);
it(
  "never resurrects a dismissed review from a stale offline response after " +
    "a successful write",
  async () => {
    const transport = vi
      .fn()
      .mockImplementation(async () => Response.json({ items: ["a"] }));
    const fetch = cachedNativeFetch(transport);
    await fetch(request());
    await fetch(request("alice", "PUT"));
    transport.mockRejectedValue(Error("offline"));
    await expect(fetch(request())).rejects.toThrow("offline");
  },
);
it(
  "keeps explicitly generated details for offline reads without pretending " +
    "offline generation succeeded",
  async () => {
    const transport = vi
      .fn()
      .mockImplementation(async () =>
        Response.json({ html: "saved meaning", enriched: true }),
      );
    const fetch = cachedNativeFetch(transport);
    const card = (enrich = false) =>
      new Request("https://savi.example/v2/review/card", {
        method: "POST",
        headers: {
          authorization: "Bearer dev:alice",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          episodeId: "ep",
          term: "言葉",
          lineText: "言葉",
          context: [],
          enrich,
        }),
      });
    await fetch(card(true));
    transport.mockRejectedValue(Error("offline"));
    expect(await (await fetch(card())).json()).toEqual({
      html: "saved meaning",
      enriched: true,
    });
    await expect(fetch(card(true))).rejects.toThrow("offline");
  },
);
it(
  "preserves cached consent and applies accepted settings writes for " +
    "offline restart",
  async () => {
    const transport = vi.fn().mockResolvedValue(
      Response.json({
        settings: {
          captureConsent: { value: { version: 1 } },
          daily: { value: 20 },
        },
      }),
    );
    const fetch = cachedNativeFetch(transport);
    const headers = {
      authorization: "Bearer dev:alice",
      "content-type": "application/json",
    };
    await fetch(new Request("https://savi.example/v2/settings", { headers }));
    transport.mockResolvedValue(Response.json({ value: 10, updatedAtMs: 7 }));
    await fetch(
      new Request("https://savi.example/v2/settings/daily", {
        method: "PUT",
        headers,
        body: JSON.stringify({ value: 10, updatedAtMs: 7 }),
      }),
    );
    transport.mockRejectedValue(Error("offline"));
    const result = await (
      await fetch(new Request("https://savi.example/v2/settings", { headers }))
    ).json();
    expect(result.settings.captureConsent.value.version).toBe(1);
    expect(result.settings.daily.value).toBe(10);
  },
);
it(
  "invalidates offline episode analysis after a learning action and " +
    "isolates transcripts",
  async () => {
    const transport = vi
      .fn()
      .mockResolvedValue(Response.json({ knownTokens: 0 }));
    const fetch = cachedNativeFetch(transport);
    const analysis = (text = "one") =>
      new Request("https://savi.example/v2/study/episode", {
        method: "POST",
        headers: {
          authorization: "Bearer dev:alice",
          "content-type": "application/json",
        },
        body: JSON.stringify({ lines: [{ text }] }),
      });
    await fetch(analysis());
    transport.mockRejectedValue(Error("offline"));
    expect(await (await fetch(analysis())).json()).toEqual({ knownTokens: 0 });
    await expect(fetch(analysis("two"))).rejects.toThrow("offline");
    transport.mockResolvedValue(Response.json({ ok: true }));
    await fetch(
      new Request("https://savi.example/v2/events", {
        method: "POST",
        headers: { authorization: "Bearer dev:alice" },
      }),
    );
    transport.mockRejectedValue(Error("offline"));
    await expect(fetch(analysis())).rejects.toThrow("offline");
  },
);

it("keeps both settings patches when writes overlap", async () => {
  const { Preferences } = await import("@capacitor/preferences");
  const headers = { authorization: "Bearer dev:learner" };
  const url = "https://savi.example/v2/settings";
  const transport = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL((input as Request).url).pathname;
    if (path.endsWith("/daily")) return Response.json({ value: 12 });
    if (path.endsWith("/transcriptSync"))
      return Response.json({ value: { enabled: false } });
    return Response.json({
      settings: { transcriptSync: { value: { enabled: true } } },
    });
  });
  const fetch = cachedNativeFetch(transport);
  await fetch(new Request(url, { headers }));
  let release!: () => void;
  let begin!: () => void;
  const waiting = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(Preferences.get).mockImplementationOnce(async ({ key }) => {
    const value = data.get(key) ?? null;
    begin();
    await gate;
    return { value };
  });
  const put = (field: string) =>
    fetch(new Request(url + "/" + field, { headers, method: "PUT" }));
  const first = put("daily");
  await waiting;
  const second = put("transcriptSync");
  await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(3));
  release();
  await Promise.all([first, second]);
  transport.mockRejectedValue(Error("offline"));
  const cached = await fetch(new Request(url, { headers }));
  expect((await cached.json()).settings).toEqual({
    daily: { value: 12 },
    transcriptSync: { value: { enabled: false } },
  });
});
it(
  "a coverage read neither overwrites nor invalidates the offline study " +
    "snapshot",
  async () => {
    const transport = vi.fn();
    const f = cachedNativeFetch(transport);
    const token =
      "header." + btoa(JSON.stringify({ sub: "coverage-reader" })) + ".sig";
    const headers = {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    };
    const study = {
      method: "POST",
      headers,
      body: JSON.stringify({ episodeId: "e", lang: "ja", lines: [] }),
    };
    transport.mockResolvedValueOnce(
      new Response(JSON.stringify({ annotated: { lines: [] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await f("https://savi.example/v2/study/episode", study);
    const before = [...data.entries()];
    transport.mockResolvedValueOnce(
      new Response(JSON.stringify({ revision: "same" }), { status: 200 }),
    );
    await f("https://savi.example/v2/study/coverage", {
      method: "POST",
      headers,
      body: JSON.stringify({ lang: "ja", terms: [], previous: "same" }),
    });
    expect([...data.entries()]).toEqual(before);
    transport.mockRejectedValueOnce(Error("offline"));
    const offline = await f("https://savi.example/v2/study/episode", study);
    expect(offline.headers.get("x-savi-offline")).toBe("1");
    expect(await offline.json()).toEqual({ annotated: { lines: [] } });
  },
);
