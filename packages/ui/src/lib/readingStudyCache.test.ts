import { readingContext } from "./readerAssistant";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "./instances";
import {
  ReadingRepository,
  readingAccountScope,
  type ReadingCache,
} from "./readingRepository";
import { ReadingStudyCache } from "./readingStudyCache";

class Cache implements ReadingCache {
  rows = new Map<string, unknown>();
  async get<T>(key: string) {
    return this.rows.get(key) as T | undefined;
  }
  async put<T>(key: string, value: T) {
    this.rows.set(key, value);
  }
  async delete(key: string) {
    this.rows.delete(key);
  }
  async all<T>() {
    return [...this.rows.values()] as T[];
  }
}
beforeEach(() => {
  api.setToken("dev:alice");
});
const repository = (cache: ReadingCache, scope = readingAccountScope()) =>
  new ReadingRepository(scope, cache);

it(
  "persists translations across instances, " + "isolating account and language",
  async () => {
    const cache = new Cache();
    const first = new ReadingStudyCache(repository(cache));
    await first.saveTranslation("ja", "en", "雨。", "Rain.");
    const reloaded = new ReadingStudyCache(repository(cache));
    expect(await reloaded.translation("ja", "en", "雨。")).toBe("Rain.");
    expect(await reloaded.translation("zh", "en", "雨。")).toBeUndefined();
    expect(await reloaded.translation("ja", "es", "雨。")).toBeUndefined();
    api.setToken("dev:bob");
    expect(
      await new ReadingStudyCache(repository(cache)).translation(
        "ja",
        "en",
        "雨。",
      ),
    ).toBeUndefined();
    await expect(
      first.saveTranslation("ja", "en", "秘密", "Secret"),
    ).rejects.toThrow("Account changed");
  },
);

it(
  "does not let storage failure " + "prevent a successful online result",
  async () => {
    const cache = new Cache();
    vi.spyOn(cache, "get").mockRejectedValue(Error("storage denied"));
    vi.spyOn(cache, "put").mockRejectedValue(Error("quota"));
    const study = new ReadingStudyCache(repository(cache));
    expect(await study.translation("ja", "en", "雨")).toBeUndefined();
    expect(await study.saveTranslation("ja", "en", "雨", "Rain")).toBe(false);
  },
);

it(
  "never caches empty dictionary responses, " + "and bounds saved entries",
  async () => {
    const cache = new Cache();
    const study = new ReadingStudyCache(repository(cache));
    const other = new ReadingStudyCache(repository(cache));
    await study.saveDictionary("ja", "unknown", { entries: [] } as never);
    expect(await study.dictionary("ja", "unknown")).toBeUndefined();
    const result = { entries: [{ readings: ["あめ"], senses: [] }] };
    for (let n = 0; n < 205; n++)
      await study.saveDictionary("ja", String(n), result as never);
    expect(await study.dictionary("ja", "0")).toBeUndefined();
    expect(await study.dictionary("ja", "204")).toEqual(result);
    expect(await other.dictionary("ja", "204")).toEqual(result);
    await study.removeDictionary("ja", "204");
    expect(await study.dictionary("ja", "204")).toBeUndefined();
    expect(await other.dictionary("ja", "204")).toBeUndefined();
    expect(await study.dictionary("ja", "203")).toEqual(result);
  },
);

it(
  "keeps enough sentence translations for a full episode while remaining " +
    "bounded",
  async () => {
    const study = new ReadingStudyCache(repository(new Cache()));
    for (let n = 0; n < 505; n++) {
      await study.saveTranslation(
        "ja",
        "en",
        `sentence ${n}`,
        `translation ${n}`,
      );
    }
    expect(await study.translation("ja", "en", "sentence 0")).toBeUndefined();
    expect(await study.translation("ja", "en", "sentence 4")).toBeUndefined();
    expect(await study.translation("ja", "en", "sentence 5")).toBe(
      "translation 5",
    );
    expect(await study.translation("ja", "en", "sentence 504")).toBe(
      "translation 504",
    );
  },
);

it(
  "loads the translation index once " + "for repeated passage lookups",
  async () => {
    const cache = new Cache();
    const readingRepository = repository(cache);
    cache.rows.set(
      `account:${readingRepository.scope}:reading-study-v1:translations`,
      [
        { key: JSON.stringify(["ja", "en", "雨。"]), value: "Rain." },
        { key: JSON.stringify(["ja", "en", "猫。"]), value: "Cat." },
      ],
    );
    const get = vi.spyOn(cache, "get");
    const study = new ReadingStudyCache(readingRepository);

    await expect(
      Promise.all([
        study.translation("ja", "en", "雨。"),
        study.translation("ja", "en", "猫。"),
        study.translation("ja", "en", "犬。"),
      ]),
    ).resolves.toEqual(["Rain.", "Cat.", undefined]);
    expect(get).toHaveBeenCalledTimes(1);
  },
);

it("refreshes a mounted reader after another wrapper saves", async () => {
  const cache = new Cache();
  const reader = new ReadingStudyCache(repository(cache));
  const writer = new ReadingStudyCache(repository(cache));
  expect(await reader.translation("ja", "en", "ame")).toBeUndefined();
  await writer.saveTranslation("ja", "en", "ame", "rain");
  expect(await reader.translation("ja", "en", "ame")).toBe("rain");
});

it("retries after a transient storage failure", async () => {
  const cache = new Cache();
  await new ReadingStudyCache(repository(cache)).saveTranslation(
    "ja",
    "en",
    "ame",
    "rain",
  );
  vi.spyOn(cache, "get").mockRejectedValueOnce(Error("busy"));
  const reader = new ReadingStudyCache(repository(cache));
  expect(await reader.translation("ja", "en", "ame")).toBeUndefined();
  expect(await reader.translation("ja", "en", "ame")).toBe("rain");
});

it("rechecks misses after a separate tab saves a translation", async () => {
  const cache = new Cache();
  const reader = new ReadingStudyCache(repository(cache));
  expect(await reader.translation("ja", "en", "ame")).toBeUndefined();
  vi.resetModules();
  const { api: otherApi } = await import("./instances");
  otherApi.setToken("dev:alice");
  const { ReadingStudyCache: OtherCache } = await import("./readingStudyCache");
  const writer = new OtherCache(repository(cache));
  expect(await writer.saveTranslation("ja", "en", "ame", "rain")).toBe(true);
  expect(await reader.translation("ja", "en", "ame")).toBe("rain");
});

it("reuses successful selections and never caches a failed retry", async () => {
  const cache = new Cache();
  const saved = new ReadingStudyCache(repository(cache));
  const load = vi
    .fn()
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue({ text: "two", words: [] });
  await expect(saved.selection("first", load)).rejects.toThrow("offline");
  await saved.selection("first", load);
  const again = new ReadingStudyCache(repository(cache));
  await again.selection("first", load);
  expect(load).toHaveBeenCalledTimes(2);
  await again.selection("other context", load);
  expect(load).toHaveBeenCalledTimes(3);
  api.setToken("dev:other");
  await expect(saved.selection("first", load)).rejects.toThrow("Account");
  await new ReadingStudyCache(repository(cache)).selection("first", load);
  expect(load).toHaveBeenCalledTimes(4);
});

it("keeps valid entries when other cached meanings are malformed", async () => {
  const cache = new Cache();
  const repo = repository(cache);
  const study = new ReadingStudyCache(repo);
  const row = (
    key: string,
    term: string,
    readings: unknown,
    glosses: unknown,
  ) => ({
    key: JSON.stringify(["ja", key]),
    value: {
      lang: "ja",
      term,
      entries: [{ kanji: [term], readings, senses: [{ glosses, pos: [] }] }],
    },
  });
  const damaged = row("空", "空", ["そら"], ["sky"]);
  Reflect.deleteProperty(damaged.value.entries[0].senses[0], "pos");
  cache.rows.set(`account:${repo.scope}:reading-study-v1:dictionary`, [
    null,
    damaged,
    row("雨", "雪", ["ゆき"], ["snow"]),
    row("月", "月", ["つき"], "moon"),
    row("木", "木", [42], ["tree"]),
    row("花", "花", ["はな"], ["flower"]),
  ]);
  expect(await study.dictionaryMeanings("ja")).toEqual(
    new Map([["花", ["flower"]]]),
  );
  for (const word of ["雨", "月", "木", "空"])
    expect(await study.dictionary("ja", word)).toBeUndefined();
  expect(await study.dictionary("ja", "花")).toMatchObject({ term: "花" });
  await study.removeDictionary("ja", "花");
  expect(await study.dictionary("ja", "花")).toBeUndefined();
});

it("preserves valid translations alongside damaged cache rows", async () => {
  const cache = new Cache();
  const repo = repository(cache);
  const study = new ReadingStudyCache(repo);
  const doc = {
    id: "chapter",
    title: "Test",
    author: "",
    lang: "ja",
    sentences: [{ text: "雨。" }],
  };
  const key = JSON.stringify([
    "contextual-translation-v4",
    "reading:chapter:0",
    0,
    {
      lang: "ja",
      sentence: "雨。",
      context: readingContext(doc.sentences, 0, false),
    },
  ]);
  const rows = [
    null,
    { key: "{", value: "broken" },
    { key: JSON.stringify(["ja", "en", key]), value: "Rain." },
  ];
  cache.rows.set(`account:${repo.scope}:reading-study-v1:translations`, rows);
  const index = await study.translationIndex();
  expect(index(doc).get(0)).toBe("Rain.");
  expect(await study.translation("ja", "en", key)).toBe("Rain.");
  api.setToken("dev:bob");
  expect(() => index(doc)).toThrow("Account changed");
});

it("reads one learner's requested subtitles in one pass", async () => {
  const cache = new Cache();
  const study = new ReadingStudyCache(repository(cache));
  await study.saveTranslation("ja", "en", "雨。", "Rain.");
  await study.saveTranslation("ja", "en", "波。", "Waves.");
  await study.saveTranslation("zh", "en", "雨。", "Wrong source.");
  await study.saveTranslation("ja", "es", "雨。", "Lluvia.");
  const read = vi.spyOn(cache, "get");
  const lines = [" 雨。 ", ...Array<string>(400).fill("雪。"), "雨。"];
  expect(await study.episodeTranslations("ja", "en", lines)).toEqual(
    new Map([["雨。", "Rain."]]),
  );
  expect(read).toHaveBeenCalledTimes(1);
  const pending = study.episodeTranslations("ja", "en", lines);
  api.setToken("dev:bob");
  await expect(pending).rejects.toThrow("Account changed");
  const next = new ReadingStudyCache(repository(cache));
  expect(await next.episodeTranslations("ja", "en", lines)).toEqual(new Map());
});

it("matches saved English lines to the current book", async () => {
  const study = new ReadingStudyCache(repository(new Cache()));
  const doc = {
    id: "book",
    lang: "ja",
    title: "海",
    author: "",
    sentences: [{ text: "波。" }],
  };
  const input = {
    lang: "ja",
    sentence: "波。",
    context: readingContext(doc.sentences, 0, false),
  };
  const key = JSON.stringify([
    "contextual-translation-v4",
    "reading:book:0",
    0,
    input,
  ]);
  await study.saveTranslation("ja", "en", key, "Waves.");
  expect((await study.bookTranslations(doc)).get(0)).toBe("Waves.");
  expect((await study.bookTranslations({ ...doc, id: "other" })).size).toBe(0);
  expect(
    (await study.bookTranslations({ ...doc, sentences: [{ text: "雨。" }] }))
      .size,
  ).toBe(0);
  api.setToken("dev:bob");
  await expect(study.bookTranslations(doc)).rejects.toThrow("Account changed");
});
