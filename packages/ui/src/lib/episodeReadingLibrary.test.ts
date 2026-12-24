// @vitest-environment jsdom
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { buildEpisodeReading } from "./episodeReading";
import { emptyReadingProgress, type ReadingRecord } from "./reading";
import type { ReadingRepository } from "./readingRepository";
import type { LibraryEpisode } from "./driveLibrary";
const state = vi.hoisted(() => ({
  scope: "test",
  enabled: false,
  md5: "a".repeat(32),
  sidecar: {
    title: "Episode",
    source: "fixture",
    lang: "ja",
    spans: [],
    lines: [
      { index: 0, text: "猫。", sourceStartMs: 1000, startMs: 0, endMs: 1000 },
    ],
  },
  episodes: [] as unknown[],
  resolve: vi.fn(),
  fetch: vi.fn(),
  metadata: vi.fn(),
}));
vi.mock("./readingRepository", () => ({
  readingAccountScope: () => state.scope,
}));
vi.mock("./audioSyncSettings", () => ({
  getAudioSync: () => ({ enabled: state.enabled }),
}));
vi.mock("./instances", () => ({
  daemonApi: {
    hasBaseUrl: true,
    baseUrl: "http://daemon",
    token: "test",
    getEpisodes: async () => ({ episodes: state.episodes }),
    fetchRaw: state.fetch,
  },
  drive: {
    listSaviFiles: async () => [],
    getMetadata: state.metadata,
  },
}));
vi.mock("./audioSource", () => ({
  resolveSidecar: async () => state.sidecar,
  resolveAudioUrl: state.resolve,
}));
import { resolveEpisodeReadingAudio } from "./episodeReadingLibrary";
Object.defineProperty(globalThis, "crypto", { value: webcrypto });
Object.defineProperty(URL, "createObjectURL", {
  value: vi.fn(),
  configurable: true,
});
const ep: LibraryEpisode = {
  id: "Show/one",
  title: "S01E01",
  show: "Show",
  showId: "show",
  captureId: "cap",
  lang: "ja",
  lineCount: 1,
  durationMs: 1000,
  takeCount: 1,
  source: "daemon",
};
let record: ReadingRecord;
let cache: Map<string, unknown>;
let saved: Blob | undefined;
const repository = {
  scope: "test",
  audio: async () => saved,
  cache: {
    get: async (k: string) => cache.get(k),
    put: async (k: string, v: unknown) => {
      cache.set(k, v);
    },
  },
} as unknown as ReadingRepository;
beforeEach(async () => {
  state.metadata.mockReset().mockResolvedValue({ md5Checksum: "a".repeat(32) });
  state.scope = "test";
  state.enabled = false;
  state.md5 = "a".repeat(32);
  state.episodes = [ep];
  cache = new Map();
  saved = undefined;
  state.sidecar.lines[0].startMs = 0;
  state.fetch.mockReset().mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          capturing: false,
          files: [{ kind: "audio", md5: state.md5 }],
        }),
      ),
  );
  state.resolve.mockReset().mockResolvedValue({ url: "http://daemon/audio" });
  record = {
    document: await buildEpisodeReading(ep, state.sidecar, null, state.md5),
    progress: emptyReadingProgress(),
    version: 1,
    updatedAtMs: 0,
  };
});
it(
  "resolves original audio only after " + "checking its revision and timing",
  async () => {
    expect((await resolveEpisodeReadingAudio(repository, record)).url).toBe(
      "http://daemon/audio",
    );
    expect(state.fetch).toHaveBeenCalledTimes(2);
    state.md5 = "b".repeat(32);
    state.resolve.mockClear();
    await expect(
      resolveEpisodeReadingAudio(repository, record),
    ).rejects.toThrow(/audio changed/);
    expect(state.resolve).not.toHaveBeenCalled();
  },
);
it("rejects a changed sidecar before attaching audio", async () => {
  state.sidecar.lines[0].startMs = 200;
  await expect(resolveEpisodeReadingAudio(repository, record)).rejects.toThrow(
    /timing changed/,
  );
  expect(state.resolve).not.toHaveBeenCalled();
});
it("revokes resolved audio if the capture changes while opening", async () => {
  const revoke = vi.fn();
  state.resolve.mockImplementation(async () => {
    state.md5 = "b".repeat(32);
    return { url: "blob:audio", revoke };
  });
  await expect(resolveEpisodeReadingAudio(repository, record)).rejects.toThrow(
    /changed while opening/,
  );
  expect(revoke).toHaveBeenCalledOnce();
});
it(
  "serves the explicitly cached snapshot offline and respects account " +
    "changes",
  async () => {
    saved = new Blob(["audio"]);
    state.episodes = [];
    const create = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:saved");
    expect((await resolveEpisodeReadingAudio(repository, record)).url).toBe(
      "blob:saved",
    );
    expect(state.fetch).not.toHaveBeenCalled();
    state.scope = "other";
    await expect(
      resolveEpisodeReadingAudio(repository, record),
    ).rejects.toThrow(/Account changed/);
    create.mockRestore();
  },
);

it(
  "uses the Drive twin after local " + "deliverables have been pruned",
  async () => {
    state.enabled = true;
    state.md5 = "";
    state.episodes = [
      {
        ...ep,
        drive: {
          captureId: ep.captureId,
          episodeId: ep.id,
          audioFileId: "audio-copy",
          sidecarFileId: "sidecar-copy",
        },
      },
    ];
    state.resolve.mockImplementation(async (e: LibraryEpisode) => ({
      url: e.source === "drive" ? "blob:drive" : "http://daemon/audio",
    }));
    expect((await resolveEpisodeReadingAudio(repository, record)).url).toBe(
      "blob:drive",
    );
    expect(state.resolve.mock.calls[0][0].source).toBe("drive");
  },
);

it(
  "keeps a previously verified snapshot " +
    "during a temporary metadata outage",
  async () => {
    state.fetch.mockImplementation(
      async () => new Response(JSON.stringify({ capturing: false, files: [] })),
    );
    const add = vi.fn();
    const existing = {
      ...repository,
      list: async () => ({
        books: [
          {
            ...record.document,
            source: record.document.source,
            progress: record.progress,
            updatedAtMs: 0,
          },
        ],
      }),
      open: async () => ({ record, pending: false }),
      add,
    } as unknown as ReadingRepository;
    const { prepareEpisodeReading } = await import("./episodeReadingLibrary");
    expect((await prepareEpisodeReading(existing, ep)).document.id).toBe(
      record.document.id,
    );
    expect(add).not.toHaveBeenCalled();
  },
);

import { configureEpisodeDownloads } from "./episodeDownloads";
import { driveLibraryEpisode } from "./driveLibrary";
import {
  loadCachedReadingCatalog,
  loadReadingCatalog,
} from "./episodeReadingLibrary";
afterEach(() => configureEpisodeDownloads(null));
it("includes saved native shows with Drive disabled", async () => {
  const remote = {
    captureId: "saved",
    episodeId: "Saved/one",
    title: "S01E01",
    lang: "ja",
    show: "Saved",
    showId: "saved",
    lineCount: 1,
    durationMs: 1000,
    audioFileId: "audio",
    sidecarFileId: "sidecar",
    subtitlesFileId: null,
    recapFileId: null,
    audioRevision: state.md5,
    sidecarRevision: state.md5,
  };
  configureEpisodeDownloads({
    list: async () => [remote],
    has: async () => true,
    verify: async () => true,
    download: async () => {},
    remove: async () => {},
  });
  state.episodes = [];
  const catalog = await loadReadingCatalog(repository);
  expect(catalog.episodes.map((e) => e.captureId)).toEqual(["saved"]);
});
it("returns a saved show catalog without refreshing its sources", async () => {
  cache.set("account:test:show-catalog", [ep]);
  state.episodes = [];

  const catalog = await loadCachedReadingCatalog(repository);

  expect(catalog.episodes).toEqual([ep]);
  expect(catalog.shows).toHaveLength(1);
  expect(state.episodes).toEqual([]);
});
it(
  "uses the verified saved native audio " +
    "revision without a Drive connection",
  async () => {
    const remote = {
      captureId: "cap",
      episodeId: ep.id,
      title: ep.title,
      lang: "ja",
      show: "Show",
      showId: "show",
      lineCount: 1,
      durationMs: 1000,
      audioFileId: "audio",
      sidecarFileId: "sidecar",
      subtitlesFileId: null,
      recapFileId: null,
      audioRevision: state.md5,
      sidecarRevision: state.md5,
    };
    configureEpisodeDownloads({
      list: async () => [remote],
      has: async () => true,
      verify: async () => true,
      download: async () => {},
      remove: async () => {},
    });
    state.episodes = [];
    state.resolve.mockResolvedValue({
      url: "https://localhost/_capacitor_file_/saved.m4a",
    });
    const document = await buildEpisodeReading(
      driveLibraryEpisode(remote),
      state.sidecar,
      null,
      state.md5,
    );
    const nativeRecord = { ...record, document };
    state.metadata.mockRejectedValue(Error("Drive disconnected"));
    expect(
      (await resolveEpisodeReadingAudio(repository, nativeRecord)).url,
    ).toContain("saved.m4a");
  },
);

it("verifies daemon audio on WebKit without AbortSignal.timeout", async () => {
  vi.stubGlobal("AbortSignal", class {});
  try {
    expect((await resolveEpisodeReadingAudio(repository, record)).url).toBe(
      "http://daemon/audio",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
