import { afterEach, expect, it, vi } from "vitest";
import { ReadingRepository } from "./readingRepository";
import { api } from "./instances";
import { emptyReadingProgress, type ReadingRecord } from "./reading";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  api.setToken("");
});
it.each([404, 405])(
  "uses the cached book only when the Reading service is missing (%i)",
  async (status) => {
    api.setToken("dev:local-reader");
    const record: ReadingRecord = {
      document: {
        id: "book",
        title: "Cached",
        author: "",
        lang: "ja",
        sentences: [{ text: "本。" }],
      },
      progress: emptyReadingProgress(),
      version: 2,
      updatedAtMs: 1,
    };
    const saved = { record, pending: false };
    const cache = {
      get: async <T>() => saved as T,
      put: async () => {},
      all: async <T>() => [saved as T],
    };
    const repo = new ReadingRepository(undefined, cache);
    const request = vi
      .spyOn(api, "fetchRaw")
      .mockImplementation(async () => new Response(null, { status }));
    expect((await repo.list()).books[0].title).toBe("Cached");
    expect(await repo.open("book")).toEqual(saved);
    // If the collection exists, the book's blank 404 remains a real failure.
    request
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ books: [] }));
    await expect(repo.open("book")).rejects.toMatchObject({ status: 404 });
    request.mockResolvedValueOnce(
      Response.json({ error: "Reading not found" }, { status: 404 }),
    );
    await expect(repo.open("book")).rejects.toThrow("Reading not found");
    request.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(repo.list()).rejects.toMatchObject({ status: 401 });
  },
);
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

it("a cached capability list cannot authorize transcript upload", async () => {
  const { loadTranscriptSync, resetTranscriptSync } =
    await import("./transcriptSyncSettings");
  const { parseReadingImport } = await import("./reading");
  api.setToken("dev:offline");
  vi.spyOn(api, "getSettings").mockResolvedValue({
    settings: { transcriptSync: { value: { enabled: true } } },
  } as never);
  await loadTranscriptSync(api);
  const fetch = vi
    .spyOn(api, "fetchRaw")
    .mockImplementation(async () =>
      Response.json(
        { capabilities: ["device-capture-reading-v1"] },
        { headers: { "x-savi-offline": "1" } },
      ),
    );
  const entries = new Map<string, unknown>();
  const cache = {
    get: async <T>(key: string) => entries.get(key) as T,
    put: async (key: string, v: unknown) => {
      entries.set(key, v);
    },
    all: async () => [],
  };
  try {
    const doc = parseReadingImport("book.txt", "猫。", "ja");
    const repo = new ReadingRepository(undefined, cache);
    expect((await repo.add({ ...doc, origin: "device-capture" })).pending).toBe(
      true,
    );
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["GET"]);
    expect((await repo.open(doc.id)).pending).toBe(true);
  } finally {
    resetTranscriptSync();
  }
});

it("keeps progress pending after a cached write acknowledgement", async () => {
  api.setToken("dev:cached-ack");
  const document = {
    id: crypto.randomUUID(),
    title: "Offline fixture",
    author: "",
    lang: "ja",
    sentences: [{ text: "雨。" }],
  };
  const progress = { ...emptyReadingProgress(), audioMs: 1000 };
  const record = {
    document,
    progress: emptyReadingProgress(),
    version: 1,
    updatedAtMs: 1,
  };
  const memory = new Map<string, unknown>();
  const cache = {
    get: async <T>(key: string) => memory.get(key) as T | undefined,
    put: async (key: string, value: unknown) => {
      memory.set(key, value);
    },
    all: async () => [],
  };
  const fetch = vi
    .spyOn(api, "fetchRaw")
    .mockImplementation(async (_url, init) =>
      init?.method === "PUT"
        ? Response.json(
            { ...record, version: 2 },
            { headers: { "x-savi-offline": "1" } },
          )
        : Response.json(record),
    );
  const repo = new ReadingRepository(undefined, cache);
  expect(await repo.add(document, undefined, progress)).toMatchObject({
    pending: true,
    record: { progress, version: 1 },
  });
  fetch.mockImplementation(async (_url, init) =>
    Response.json(
      init?.method === "PUT" ? { ...record, progress, version: 2 } : record,
    ),
  );
  expect(await repo.sync(document.id)).toMatchObject({
    pending: false,
    record: { progress, version: 2 },
  });
});
