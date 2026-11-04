import { afterEach, expect, it, vi } from "vitest";
import { ReadingRepository } from "./readingRepository";
import { api } from "./instances";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  api.setToken("");
});
it("syncs readings on WebKit without AbortSignal.timeout", async () => {
  vi.stubGlobal("AbortSignal", class {});
  api.setToken("dev:webkit");
  const request = vi
    .spyOn(api, "fetchRaw")
    .mockResolvedValue(new Response(JSON.stringify({ books: [] })));
  const cache = {
    get: async () => undefined,
    put: async () => {},
    all: async () => [],
  };
  try {
    expect((await new ReadingRepository(undefined, cache).list()).offline).toBe(
      false,
    );
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
it(
  "aborts stalled sync requests and " + "releases timeout after success",
  async () => {
    vi.useFakeTimers();
    api.setToken("dev:webkit");
    vi.spyOn(api, "fetchRaw").mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener(
            "abort",
            () => reject(Error("timeout")),
            { once: true },
          );
        }),
    );
    const cache = {
      get: async () => undefined,
      put: async () => {},
      all: async () => [],
    };
    const pending = new ReadingRepository(undefined, cache).list();
    await vi.advanceTimersByTimeAsync(15001);
    expect((await pending).offline).toBe(true);
    vi.mocked(api.fetchRaw).mockResolvedValue(
      new Response(JSON.stringify({ books: [] })),
    );
    await new ReadingRepository(undefined, cache).list();
    expect(vi.getTimerCount()).toBe(0);
  },
);
it("settles even when the native fetch bridge ignores abort", async () => {
  vi.useFakeTimers();
  api.setToken("dev:webkit");
  let release!: () => void;
  vi.spyOn(api, "fetchRaw").mockImplementation(
    () =>
      new Promise((resolve) => {
        release = () => resolve(new Response(JSON.stringify({ books: [] })));
      }),
  );
  let settled = false;
  const cache = {
    get: async () => undefined,
    put: async () => {},
    all: async () => [],
  };
  const pending = new ReadingRepository(undefined, cache)
    .list()
    .then((value) => {
      settled = true;
      return value;
    });
  await vi.advanceTimersByTimeAsync(15001);
  try {
    expect(settled).toBe(true);
  } finally {
    release();
    await pending;
  }
});
