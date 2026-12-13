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
    const study = new ReadingStudyCache(repository(new Cache()));
    await study.saveDictionary("ja", "unknown", { entries: [] } as never);
    expect(await study.dictionary("ja", "unknown")).toBeUndefined();
    const result = { entries: [{ readings: ["あめ"], senses: [] }] };
    for (let n = 0; n < 205; n++)
      await study.saveDictionary("ja", String(n), result as never);
    expect(await study.dictionary("ja", "0")).toBeUndefined();
    expect(await study.dictionary("ja", "204")).toEqual(result);
  },
);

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
