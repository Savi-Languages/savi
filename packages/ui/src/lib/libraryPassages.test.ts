import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, daemonApi } from "./instances";
import { localPassages, passageDestination } from "./libraryPassages";
import { definitionHints, searchPassages } from "./transcriptSearch";
import {
  emptyReadingProgress,
  samePassageTiming,
  readingSummary,
  type ReadingRecord,
} from "./reading";
import {
  ReadingRepository,
  storeReadingCopy,
  type ReadingCache,
} from "./readingRepository";
import { bumpLibrary } from "./libraryRevision";

class TestCache implements ReadingCache {
  data = new Map<string, unknown>();
  async get<T>(key: string) {
    return this.data.get(key) as T | undefined;
  }
  async put<T>(key: string, value: T) {
    this.data.set(key, value);
  }
  async all<T>(prefix: string) {
    return Array.from(this.data.entries())
      .filter(([key]) => key.startsWith(prefix))
      .map(([, v]) => v as T);
  }
}
const record: ReadingRecord = {
  document: {
    id: "chapter",
    lang: "ja",
    title: "夕暮れ",
    author: "",
    sentences: [
      { text: "雨。", startMs: 50, endMs: 200 },
      { text: "雨。", startMs: 1100, endMs: 1300 },
    ],
  },
  progress: emptyReadingProgress(),
  version: 1,
  updatedAtMs: 1,
};
const books = [readingSummary(record)];
const signal = new AbortController().signal;

it("rejects a replaced subtitle at the same index and time", async () => {
  const cache = new TestCache();
  const repo = new ReadingRepository(undefined, cache);
  const saved = structuredClone(record);
  const cue = { index: 4, startMs: 9000, endMs: 9200 };
  saved.document.sentences[1].sourceCue = cue;
  await storeReadingCopy(cache, repo.scope, { record: saved, pending: false });
  const [source] = (await localPassages(repo, books, "ja", signal)).sources;
  const hit = source.lines[1];
  const route = await passageDestination(repo, source, hit);
  expect(route.encounter.index).toBe(1);
  const changed = structuredClone(saved);
  changed.document.sentences[1].sourceCue = {
    ...cue,
    index: 9,
    startMs: 18000,
    endMs: 18200,
  };
  await storeReadingCopy(cache, repo.scope, {
    record: changed,
    pending: false,
  });
  expect(
    samePassageTiming(route.encounter.timing, changed.document.sentences[1]),
  ).toBe(false);
  await expect(passageDestination(repo, source, hit)).rejects.toThrow(
    /changed/,
  );
});
beforeEach(() => {
  api.setToken("dev:alice");
  daemonApi.setBaseUrl("");
  bumpLibrary();
});
afterEach(() => {
  vi.restoreAllMocks();
  api.setToken("");
  daemonApi.setBaseUrl("");
});

it("rejects changed, deleted and foreign passages offline", async () => {
  const cache = new TestCache();
  const repo = new ReadingRepository(undefined, cache);
  const fetch = vi.spyOn(api, "fetchRaw").mockRejectedValue(Error("offline"));
  await storeReadingCopy(cache, repo.scope, { record, pending: false });
  const search = () => localPassages(repo, books, "ja", signal);
  const [source] = (await search()).sources;
  const [, hit] = searchPassages(source.lines, "雨");
  expect(await passageDestination(repo, source, hit)).toEqual({
    page: "reading",
    bookId: "chapter",
    encounter: {
      index: 1,
      text: "雨。",
      listen: true,
      timing: { startMs: 1100, endMs: 1300 },
    },
  });
  expect((await localPassages(repo, books, "es", signal)).sources).toEqual([]);
  const edited = structuredClone(record);
  edited.document.sentences[1].text = "晴れ。";
  await storeReadingCopy(cache, repo.scope, { record: edited, pending: true });
  await expect(passageDestination(repo, source, hit)).rejects.toThrow(
    /changed/,
  );
  expect(searchPassages((await search()).sources[0].lines, "雨")).toHaveLength(
    1,
  );
  api.setToken("dev:bob");
  await expect(search()).rejects.toThrow(/Account changed/);
  const bob = new ReadingRepository(undefined, cache);
  expect((await localPassages(bob, books, "ja", signal)).sources).toEqual([]);
  api.setToken("dev:alice");
  cache.data.clear();
  expect((await search()).sources).toEqual([]);
  await expect(passageDestination(repo, source, hit)).rejects.toThrow(
    /no longer/,
  );
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["missing", "rejected"])(
  "searches the local text when the translation index is %s",
  async (mode) => {
    const cache = new TestCache();
    const repo = new ReadingRepository(undefined, cache);
    await storeReadingCopy(cache, repo.scope, { record, pending: false });
    const key = `account:${repo.scope}:reading-study-v1:translations`;
    if (mode === "rejected") {
      const read = cache.get.bind(cache);
      cache.get = async (name) => {
        if (name === key) throw Error("Unavailable");
        return read(name);
      };
    } else cache.data.set(key, { damaged: true });
    const result = await localPassages(repo, books, "ja", signal);
    expect(searchPassages(result.sources[0].lines, "雨")).toHaveLength(2);
    if (mode === "rejected") expect(result.incomplete).toBe(true);
  },
);

it("keeps search annotations with their language and exact line", async () => {
  daemonApi.setBaseUrl("http://127.0.0.1:38000");
  const repo = new ReadingRepository(undefined, new TestCache());
  vi.spyOn(daemonApi, "getEpisodes").mockResolvedValue({
    episodes: [
      {
        id: "one",
        title: "Study",
        lang: "ja",
        captureId: "fixture",
        lineCount: 1,
        durationMs: 2000,
        takeCount: 1,
      },
    ],
  });
  vi.spyOn(daemonApi, "getSidecar").mockResolvedValue({
    title: "Study",
    lang: "ja",
    source: "fixture",
    spans: [],
    lines: [
      { index: 7, text: "雨", startMs: 0, endMs: 1000, sourceStartMs: 0 },
    ],
  });
  const annotated = vi.spyOn(daemonApi, "getAnnotated");
  const load = async (lang: string, text: string, reading: string) => {
    annotated.mockResolvedValue({
      lang,
      lines: [
        { index: 7, tokens: [{ text, lemma: "雨", reading, bucket: "known" }] },
        { index: 9, tokens: [{ text: "雪", lemma: "雪", bucket: "known" }] },
      ],
    });
    return (await localPassages(repo, [], "ja", signal)).sources[0];
  };
  for (const tag of ["ja-JP", ""]) {
    const ok = await load(tag, "雨", "あめ");
    expect(searchPassages(ok.lines, "あめ")).toHaveLength(1);
    expect(ok.known?.has("雨")).toBe(true);
  }
  const other = await load("zh", "雨", "yu");
  expect(searchPassages(other.lines, "雨")).toHaveLength(1);
  expect(searchPassages(other.lines, "yu")).toHaveLength(0);
  expect(other.known?.has("雨")).toBeFalsy();
  const invalid = await load(42 as never, "雨", "yu");
  expect(invalid).toBeDefined();
  expect(searchPassages(invalid.lines, "雨")).toHaveLength(1);
  expect(searchPassages(invalid.lines, "yu")).toHaveLength(0);
  expect(invalid.known).toBeUndefined();
  const stale = await load("ja", "別", "べつ");
  expect(stale.known?.has("雨")).toBeFalsy();
  expect(stale.known?.has("雪")).toBeFalsy();
  expect(searchPassages(stale.lines, "雨")).toHaveLength(1);
});

it("updates local lemmas after capture or deletion", async () => {
  daemonApi.setBaseUrl("http://127.0.0.1:38000");
  const repo = new ReadingRepository(undefined, new TestCache());
  const episodes = vi.spyOn(daemonApi, "getEpisodes").mockResolvedValue({
    episodes: [1, 2].map((i) => ({
      id: "s" + i,
      title: "Show " + i,
      lang: "es",
      captureId: "episode" + i,
      lineCount: 1,
      durationMs: 2000,
      takeCount: 1,
    })),
  });
  vi.spyOn(daemonApi, "getSidecar").mockImplementation(async (id) => ({
    title: id,
    lang: "es",
    source: "fixture",
    spans: [],
    lines: [
      {
        index: 7,
        text: id === "s2" ? "Fui ayer" : "No",
        startMs: 200,
        endMs: 1400,
        sourceStartMs: 9900,
      },
    ],
  }));
  vi.spyOn(daemonApi, "getAnnotated").mockImplementation(async (id) => ({
    lang: "es",
    lines:
      id === "s2"
        ? [
            {
              index: 7,
              tokens: [
                { text: "Fui", lemma: "ir", bucket: "new" },
                { text: " " },
                { text: "ayer", lemma: "ayer", bucket: "known" },
              ],
            },
          ]
        : [],
  }));
  const data = await localPassages(repo, [], "es", signal);
  expect(data.sources).toHaveLength(2);
  const second = data.sources[1];
  expect(searchPassages(second.lines, "ir", second.known)).toMatchObject([
    {
      index: 0,
      match: "Base form",
      startMs: 200,
      sourceCue: { index: 7, startMs: 9900 },
    },
  ]);
  episodes.mockResolvedValue({ episodes: [] });
  bumpLibrary();
  expect((await localPassages(repo, [], "es", signal)).sources).toHaveLength(0);
});

it("searches local definitions without fetching", async () => {
  const cache = new TestCache();
  const repo = new ReadingRepository(undefined, cache);
  const fetch = vi.spyOn(api, "fetchRaw").mockRejectedValue(Error("offline"));
  await storeReadingCopy(cache, repo.scope, { record, pending: false });
  const { ReadingStudyCache } = await import("./readingStudyCache");
  const study = new ReadingStudyCache(repo);
  const meaning = {
    lang: "ja",
    term: "雨",
    entries: [
      {
        kanji: ["雨"],
        readings: ["あめ"],
        senses: [{ glosses: ["rainfall", "rain shower"], pos: [] }],
      },
    ],
  };
  await study.saveDictionary("ja", "雨", meaning);
  const search = () => localPassages(repo, books, "ja", signal);
  const result = await search();
  const lines = result.sources[0].lines;
  const find = (query: string) =>
    searchPassages(
      lines,
      query,
      undefined,
      definitionHints(result.meanings, query),
    );
  const hits = find("shower");
  expect(hits).toHaveLength(2);
  expect(hits[1]).toMatchObject({
    index: 1,
    match: "Dictionary hint",
    hint: "雨 · rain shower",
  });
  expect(find("fall")).toEqual([]);
  expect(find("雨")[0].match).toBe("Text");
  await study.removeDictionary("ja", "雨");
  expect((await search()).meanings.size).toBe(0);
  await study.saveDictionary("ja-JP", "雨", meaning);
  await study.saveDictionary("zh", "雨", {
    ...meaning,
    lang: "zh",
    entries: [
      {
        kanji: [],
        readings: ["yu"],
        senses: [{ glosses: ["other"], pos: [] }],
      },
    ],
  });
  const regional = await search();
  expect(definitionHints(regional.meanings, "rain").get("雨")).toBe(
    "雨 · rain shower",
  );
  expect(definitionHints(regional.meanings, "other").size).toBe(0);
  api.setToken("dev:bob");
  await expect(search()).rejects.toThrow("Account changed");
  const bob = new ReadingRepository(undefined, cache);
  expect((await localPassages(bob, books, "ja", signal)).meanings.size).toBe(0);
  expect(fetch).not.toHaveBeenCalled();
});

it("opens the right cue with compatible regional tags", async () => {
  const repo = new ReadingRepository(undefined, new TestCache());
  daemonApi.setBaseUrl("http://127.0.0.1:38000");
  const ep = {
    id: "regional",
    title: "Regional",
    lang: "ja",
    captureId: "regional",
    durationMs: 5200,
    lineCount: 2,
    takeCount: 1,
  };
  vi.spyOn(daemonApi, "getEpisodes").mockResolvedValue({ episodes: [ep] });
  vi.spyOn(daemonApi, "getSidecar").mockResolvedValue({
    title: ep.title,
    lang: "ja-JP",
    source: "fixture",
    spans: [],
    lines: [0, 4000].map((startMs, index) => ({
      index,
      text: "同じ言葉",
      startMs,
      endMs: startMs + 900,
      sourceStartMs: startMs + 1000,
    })),
  });
  vi.spyOn(daemonApi, "getAnnotated").mockRejectedValue(Error("offline"));
  vi.spyOn(daemonApi, "fetchRaw").mockRejectedValue(Error("no media"));
  vi.spyOn(api, "fetchRaw").mockRejectedValue(Error("offline"));
  const [source] = (await localPassages(repo, [], "ja", signal)).sources;
  const second = searchPassages(source.lines, "同じ")[1];
  expect(second.startMs).toBe(4000);
  const result = await passageDestination(repo, source, second);
  expect(result.encounter).toMatchObject({
    index: 1,
    text: "同じ言葉",
    timing: { startMs: 4000 },
  });
  await expect(
    passageDestination(repo, source, { ...second, lang: "es" }),
  ).rejects.toThrow();
});

it("rechecks offline downloads when opening a late cue", async () => {
  const { episodeCache } = await import("./instances");
  const repo = new ReadingRepository(undefined, new TestCache());
  const local = vi
    .spyOn(daemonApi, "fetchRaw")
    .mockRejectedValue(Error("offline"));
  vi.spyOn(api, "fetchRaw").mockRejectedValue(Error("offline"));
  const episode = {
    id: "downloaded",
    title: "On device",
    lang: "ja",
    captureId: "qa-download",
    lineCount: 320,
    durationMs: 640000,
    takeCount: 1,
  };
  const copies = vi
    .spyOn(episodeCache, "listDownloadedSummaries")
    .mockResolvedValue([episode]);
  const sidecar = {
    title: episode.title,
    lang: "ja",
    source: "fixture",
    spans: [],
    lines: Array.from({ length: 320 }, (_, index) => ({
      text: index === 0 || index === 319 ? "同じ言葉" : "文字 " + index,
      index,
      startMs: index * 2000,
      endMs: index * 2000 + 900,
      sourceStartMs: 34000 + index * 2000,
    })),
  };
  const saved = vi
    .spyOn(episodeCache, "saved")
    .mockImplementation(async (id, kind, captureId) => {
      if (id !== episode.id || captureId !== episode.captureId)
        throw Error("invalid download");
      return kind === "sidecar"
        ? Response.json(sidecar)
        : new Response(new Uint8Array([1, 2, 3]));
    });
  const audioRead = vi.fn();
  vi.spyOn(episodeCache, "searchPair").mockImplementation(
    async (id, captureId) => {
      const audio = new Response(new Uint8Array([1, 2, 3]));
      const read = audio.blob.bind(audio);
      vi.spyOn(audio, "blob").mockImplementation(() => {
        audioRead();
        return read();
      });
      return {
        sidecar: await episodeCache.saved(id, "sidecar", captureId),
        audio,
      };
    },
  );
  const load = async () =>
    localPassages(repo, (await repo.listCached()).books, "ja", signal);
  const { sources } = await load();
  expect(sources).toHaveLength(1);
  const hits = searchPassages(sources[0].lines, "同じ言葉");
  expect(hits.map((x) => x.startMs)).toEqual([0, 638000]);
  expect(saved.mock.calls.every(([, kind]) => kind === "sidecar")).toBe(true);
  expect(audioRead).not.toHaveBeenCalled();
  const route = await passageDestination(repo, sources[0], hits[1]);
  expect(audioRead).toHaveBeenCalledTimes(1);
  expect(route.encounter).toMatchObject({
    index: 319,
    timing: { startMs: 638000, sourceCue: { startMs: 672000 } },
    download: { scope: repo.scope, id: route.bookId },
  });
  await repo.save(
    route.bookId,
    (old) => ({ ...old, bookmarks: [0], sentence: 1, audioMs: 2100 }),
    true,
  );
  sidecar.lines[319].text = "編集";
  await expect(passageDestination(repo, sources[0], hits[1])).rejects.toThrow();
  const changed = (await load()).sources[0];
  expect(searchPassages(changed.lines, "同じ言葉")).toHaveLength(1);
  expect(searchPassages(changed.lines, "編集")[0].index).toBe(319);
  const damaged = new Response();
  vi.spyOn(damaged, "blob").mockRejectedValue(Error("unreadable media"));
  vi.mocked(episodeCache.searchPair).mockResolvedValueOnce({
    sidecar: Response.json(sidecar),
    audio: damaged,
  });
  const textOnly = await passageDestination(repo, changed, changed.lines[319]);
  expect(textOnly.encounter.download).toBeUndefined();
  expect(
    (await repo.cachedDocument(textOnly.bookId))?.sentences[319].text,
  ).toBe("編集");
  const revised = (await repo.listCached()).books.find(
    (book) => book.id === textOnly.bookId,
  );
  expect(revised?.progress).toMatchObject({ bookmarks: [0], sentence: 1 });
  copies.mockResolvedValue([]);
  expect((await localPassages(repo, [], "ja", signal)).sources).toHaveLength(0);
  expect(local).not.toHaveBeenCalled();
});

it("pairs a live transcript only with its own download", async () => {
  const { episodeCache } = await import("./instances");
  const repo = new ReadingRepository(undefined, new TestCache());
  const ep = {
    id: "same-id",
    lang: "ja",
    captureId: "current",
    title: "Current",
    lineCount: 1,
    durationMs: 900,
    takeCount: 1,
  };
  const data = {
    title: ep.title,
    lang: ep.lang,
    source: "fixture",
    spans: [],
    lines: [
      {
        text: "新しい文章",
        index: 0,
        startMs: 0,
        endMs: 900,
        sourceStartMs: 5000,
      },
    ],
  };
  daemonApi.setBaseUrl("http://127.0.0.1:38000");
  vi.spyOn(daemonApi, "getEpisodes").mockResolvedValue({ episodes: [ep] });
  vi.spyOn(daemonApi, "getSidecar").mockImplementation(async (_id, original) =>
    original
      ? data
      : { ...data, lines: [{ ...data.lines[0], text: "別の人" }] },
  );
  vi.spyOn(daemonApi, "getAnnotated").mockRejectedValue(Error("offline"));
  vi.spyOn(daemonApi, "fetchRaw").mockRejectedValue(Error("no manifest"));
  vi.spyOn(api, "fetchRaw").mockRejectedValue(Error("offline"));
  const downloads = vi
    .spyOn(episodeCache, "listDownloadedSummaries")
    .mockResolvedValue([]);
  const load = async () =>
    (await localPassages(repo, [], "ja", signal)).sources;
  const [live] = await load();
  expect(live.lines[0].text).toBe("新しい文章");
  expect(live.download).toBeUndefined();
  downloads.mockResolvedValue([ep]);
  vi.spyOn(episodeCache, "searchPair").mockImplementation(async () => ({
    sidecar: Response.json(data),
    audio: new Response(new Uint8Array([1, 2, 3])),
  }));
  const both = await load();
  expect(both).toHaveLength(1);
  // The computer can go away after Search, before the first Reader open.
  const offline = new ReadingRepository(undefined, new TestCache());
  const liveRead = vi.mocked(daemonApi.getSidecar).mockClear();
  vi.mocked(episodeCache.searchPair).mockResolvedValueOnce({
    sidecar: Response.json({ ...data, lines: [] }),
    audio: new Response(new Uint8Array([0])),
  });
  await expect(
    passageDestination(offline, both[0], both[0].lines[0]),
  ).rejects.toThrow(/changed/);
  expect((await offline.listCached()).books).toHaveLength(0);
  expect(liveRead).not.toHaveBeenCalled();
  liveRead.mockRejectedValueOnce(Error("offline"));
  const opened = await passageDestination(offline, both[0], both[0].lines[0]);
  expect(liveRead).toHaveBeenCalledTimes(1);
  expect(opened.encounter.download?.audio.size).toBe(3);
  expect(opened.encounter.timing.sourceCue?.startMs).toBe(5000);
  const cached = await offline.cachedDocument(opened.bookId);
  expect(cached?.sentences[0].text).toBe("新しい文章");
  expect(cached?.source?.audioMd5).toBeFalsy();
  const route = await passageDestination(repo, both[0], both[0].lines[0]);
  expect(liveRead).toHaveBeenCalledTimes(2);
  expect(route.encounter.download?.audio.size).toBe(3);
  // The Reader now has a matching snapshot. An earlier browser download
  // must not displace this still-current, confirmed transcript.
  const stale = { ...data, lines: [{ ...data.lines[0], text: "古い文章" }] };
  vi.mocked(episodeCache.searchPair).mockResolvedValueOnce({
    sidecar: Response.json(stale),
    audio: new Response(new Uint8Array([0])),
  });
  const books = (await repo.listCached()).books;
  expect(books).toHaveLength(1);
  const current = (await localPassages(repo, books, "ja", signal)).sources;
  expect(current).toHaveLength(1);
  expect(current[0].lines[0].text).toBe("新しい文章");
  expect(current[0].download).toBeUndefined();
});

it("keeps offline text accessible without timing or audio", async () => {
  const cache = new TestCache();
  const repo = new ReadingRepository(undefined, cache);
  const saved = structuredClone(record);
  saved.document.sentences = [{ text: "文字のみ" }];
  await storeReadingCopy(cache, repo.scope, { record: saved, pending: false });
  const [source] = (await localPassages(repo, books, "ja", signal)).sources;
  const [line] = searchPassages(source.lines, "文字");
  expect(
    (await passageDestination(repo, source, line)).encounter,
  ).toMatchObject({ index: 0, text: "文字のみ", listen: false });
});
