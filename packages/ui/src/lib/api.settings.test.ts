import { getAppLang, loadAppLang, setAppLang } from "./appLang";
import {
  getConsentState,
  resetCaptureConsent,
  loadCaptureConsent,
} from "./captureConsent";

import { afterEach, expect, it, vi } from "vitest";
import { ApiClient } from "./api";
function setup(handler: () => Promise<Response> = async () => response(200)) {
  const data = new Map<string, string>();
  const fetch = vi.fn(handler);
  const api = new ApiClient({
    defaultOrigin: "https://test.invalid",
    storage: {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => {
        data.set(k, v);
      },
      removeItem: (k) => {
        data.delete(k);
      },
    },
    fetchFn: fetch,
  });
  api.setToken("first");
  return { api, fetch };
}
function response(
  status: number,
  value: unknown = { settings: { answer: { value: 1 } } },
  headers = {},
) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it.each([404, 405, 409])(
  "never falls back to an unconditional PUT on HTTP %i",
  async (status) => {
    const { api } = setup();
    const calls: Request[] = [];
    api.setFetchFn(async (input, init) => {
      calls.push(new Request(input, init));
      return response(status, { error: "Unsupported or stale" });
    });
    const key = "offlineMix1_1234567890abcdef12345678";
    await expect(api.putSetting(key, "packed", 17, 0)).rejects.toMatchObject({
      status,
    });
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).pathname).toBe(
      "/v2/settings/" + key + "/if-version",
    );
    expect(calls[0].method).toBe("PUT");
    expect(await calls[0].json()).toEqual({
      expectedVersion: 0,
      value: "packed",
      updatedAtMs: 17,
    });
  },
);

it("preserves ordinary settings requests", async () => {
  const { api } = setup();
  let request: Request | undefined;
  api.setFetchFn(async (input, init) => {
    request = new Request(input, init);
    return response(200, { value: 12, version: 1, updatedAtMs: 3 });
  });
  await api.putSetting("daily", 12, 3);
  expect(new URL(request!.url).pathname).toBe("/v2/settings/daily");
  expect(await request!.json()).toEqual({ value: 12, updatedAtMs: 3 });
});

it(
  "shares concurrent reads and " + "briefly reuses successful settings",
  async () => {
    const { api, fetch } = setup();
    await Promise.all(Array.from({ length: 100 }, () => api.getSettings()));
    await api.getSettings();
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);
it("shares a new read across decisions after an earlier request", async () => {
  const { api, fetch } = setup();
  const first = api.getSettings();
  fetch.mockResolvedValueOnce(
    response(200, { settings: { answer: { value: 2 } } }),
  );
  const fresh = () =>
    api.getSettings("readingMarks", { fresh: "after-pending" });
  const decisions = Promise.all([fresh(), fresh()]);
  const normal = api.getSettings("other", { fresh: true });
  expect((await first).settings.answer.value).toBe(1);
  expect((await normal).settings.answer.value).toBe(1);
  expect((await decisions).map((r) => r.settings.answer.value)).toEqual([2, 2]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("never follows an earlier settings read into a new account", async () => {
  const { api, fetch } = setup();
  const first = api.getSettings();
  const next = api.getSettings("readingMarks", { fresh: "after-pending" });
  api.setToken("second");
  await Promise.all(
    [first, next].map((p) => expect(p).rejects.toThrow(/changed/)),
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("keeps backoff after a failed earlier settings read", async () => {
  const { api, fetch } = setup(async () => response(503));
  const first = api.getSettings();
  const next = api.getSettings("readingMarks", { fresh: "after-pending" });
  await Promise.all([first, next].map((p) => expect(p).rejects.toThrow()));
  expect(fetch).toHaveBeenCalledTimes(1);
});

it(
  "bounds sequential failures, " + "honors Retry-After, then recovers",
  async () => {
    vi.useFakeTimers();
    const { api, fetch } = setup(async () =>
      response(503, {}, { "Retry-After": "20" }),
    );
    for (let n = 0; n < 100; n++) await api.getSettings().catch(() => {});
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(19000);
    await expect(
      api.getSettings("captureConsent", { retry: "immediate" }),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockResolvedValue(response(200));
    vi.advanceTimersByTime(1001);
    await api.getSettings();
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);
it("cancels a deferred settings retry after an account switch", async () => {
  vi.useFakeTimers();
  const { api, fetch } = setup(async () =>
    response(503, {}, { "Retry-After": "2" }),
  );
  await expect(api.getSettings()).rejects.toThrow();
  const waiting = api.getSettings("audioSyncSettings", { retry: "wait" });
  const rejected = expect(waiting).rejects.toThrow(/changed|superseded/i);
  api.setToken("second");
  await vi.advanceTimersByTimeAsync(2000);
  await rejected;
  expect(fetch).toHaveBeenCalledTimes(1);
});
it(
  "expires successful settings and does not leak them between " +
    "accounts/backends",
  async () => {
    vi.useFakeTimers();
    const { api, fetch } = setup();
    await api.getSettings();
    vi.advanceTimersByTime(5001);
    await api.getSettings();
    expect(fetch).toHaveBeenCalledTimes(2);
    api.setToken("second");
    fetch.mockResolvedValue(
      response(200, { settings: { answer: { value: 2 } } }),
    );
    expect((await api.getSettings()).settings.answer.value).toBe(2);
    api.setBaseUrl("https://other.invalid");
    fetch.mockResolvedValue(
      response(200, { settings: { answer: { value: 3 } } }),
    );
    expect((await api.getSettings()).settings.answer.value).toBe(3);
    expect(fetch).toHaveBeenCalledTimes(4);
    api.setBaseUrl("https://other.invalid/");
    await api.getSettings();
    expect(fetch).toHaveBeenCalledTimes(4);
  },
);
it(
  "rejects an old account response " + "even without another settings read",
  async () => {
    let finish!: (r: Response) => void;
    const { api } = setup(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    );
    const pending = api.getSettings();
    api.setToken("second");
    finish(response(200));
    await expect(pending).rejects.toThrow(/changed|superseded/i);
  },
);
it(
  "a write fences a stale GET and " + "invalidates the completed cache",
  async () => {
    let finish!: (r: Response) => void;
    const { api, fetch } = setup(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    );
    const pending = api.getSettings();
    fetch.mockResolvedValue(
      response(200, { value: 2, version: 2, updatedAtMs: 2 }),
    );
    await api.putSetting("answer", 2, 2);
    fetch.mockResolvedValue(
      response(200, { settings: { answer: { value: 2 } } }),
    );
    finish(response(200));
    expect((await pending).settings.answer.value).toBe(2);
    expect((await api.getSettings()).settings.answer.value).toBe(2);
  },
);
it(
  "bounds unauthorized retries and lets fresh credentials recover " +
    "immediately",
  async () => {
    vi.useFakeTimers();
    const { api, fetch } = setup(async () => response(401));
    await api.getSettings().catch(() => {});
    vi.advanceTimersByTime(29000);
    await api.getSettings().catch(() => {});
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1001);
    await api.getSettings().catch(() => {});
    expect(fetch).toHaveBeenCalledTimes(2);
    api.setToken("refreshed");
    fetch.mockResolvedValue(response(200));
    await api.getSettings();
    expect(fetch).toHaveBeenCalledTimes(3);
  },
);

it(
  "copies JSON settings without requiring " +
    "structuredClone in older WebViews",
  async () => {
    vi.stubGlobal("structuredClone", undefined);
    const { api } = setup();
    const first = await api.getSettings();
    first.settings.answer.value = 99;
    expect((await api.getSettings()).settings.answer.value).toBe(1);
  },
);

it("settings reads wait for a pending write to commit", async () => {
  const { api, fetch } = setup();
  let finish!: (r: Response) => void;
  fetch.mockImplementationOnce(() => new Promise((r) => (finish = r)));
  const saving = api.putSetting("answer", 2, 2);
  fetch.mockResolvedValue(response(200));
  let delivered = false;
  const reading = api.getSettings().then((r) => {
    delivered = true;
    return r;
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(delivered).toBe(false);
  fetch.mockResolvedValue(
    response(200, { settings: { answer: { value: 2 } } }),
  );
  finish(response(200, { value: 2, version: 2, updatedAtMs: 2 }));
  await saving;
  expect((await reading).settings.answer.value).toBe(2);
});
it(
  "a same-account JWT rotation does not turn a successful settings write " +
    "into failure",
  async () => {
    const jwt = (n: number) =>
      "header." +
      btoa(JSON.stringify({ sub: "same-user", iat: n })) +
      ".signature";
    const { api, fetch } = setup();
    api.setToken(jwt(1));
    let finish!: (r: Response) => void;
    fetch.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const saving = api.putSetting("answer", 2, 2);
    api.setToken(jwt(2));
    finish(response(200, { value: 2, version: 2, updatedAtMs: 2 }));
    await expect(saving).resolves.toMatchObject({ value: 2 });
  },
);

it.each([null, {}, { settings: [] }, { settings: "x" }, { settings: null }])(
  "rejects malformed settings %j",
  async (body) => {
    const { api } = setup(async () => response(200, body));
    await expect(api.getSettings()).rejects.toThrow("Invalid settings");
  },
);

it("recovers from a blank body and accepts empty settings", async () => {
  vi.useFakeTimers();
  const { api, fetch } = setup(async () => response(200, { settings: {} }));
  fetch.mockResolvedValueOnce(new Response(""));
  await expect(api.getSettings()).rejects.toThrow();
  vi.advanceTimersByTime(6000);
  expect(await api.getSettings()).toEqual({ settings: {} });
});

it.each([200, 503])("keeps a local edit across PUT %i", async (status) => {
  const previous = getAppLang();
  const { api, fetch } = setup(async () =>
    response(200, { settings: { targetLanguage: { value: "ja" } } }),
  );
  fetch.mockResolvedValueOnce(response(200, { settings: {} }));
  fetch.mockResolvedValueOnce(response(status, { value: "fr" }));
  const loading = loadAppLang(api);
  setAppLang("fr", api);
  await loading;
  expect(getAppLang()).toBe("fr");
  setAppLang(previous);
});

it("retries unknown consent until a valid response", async () => {
  vi.useFakeTimers();
  resetCaptureConsent();
  const { api, fetch } = setup();
  fetch.mockResolvedValueOnce(response(503));
  await loadCaptureConsent(api);
  await vi.advanceTimersByTimeAsync(100);
  expect(getConsentState().status).toBe("error");
  await vi.advanceTimersByTimeAsync(6000);
  await loadCaptureConsent(api, { retry: true });
  expect(getConsentState().status).toBe("needed");
  resetCaptureConsent();
});
