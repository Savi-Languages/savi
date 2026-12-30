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
