import { beforeEach, expect, it, vi } from "vitest";
import { api } from "./instances";
import { ReadingRepository, readingAccountScope, type ReadingCache } from "./readingRepository";
import { ReadingStudyCache } from "./readingStudyCache";

class Cache implements ReadingCache {
  rows = new Map<string, unknown>();
  async get<T>(key: string) { return this.rows.get(key) as T | undefined; }
  async put<T>(key: string, value: T) { this.rows.set(key, value); }
  async all<T>() { return [...this.rows.values()] as T[]; }
}
beforeEach(() => { api.setToken("dev:alice"); });
const repository = (cache: ReadingCache, scope = readingAccountScope()) => new ReadingRepository(scope, cache);

it("persists translations across instances, isolating account and language", async () => {
  const cache = new Cache();
  const first = new ReadingStudyCache(repository(cache));
  await first.saveTranslation("ja", "en", "雨。", "Rain.");
  const reloaded = new ReadingStudyCache(repository(cache));
  expect(await reloaded.translation("ja", "en", "雨。")).toBe("Rain.");
  expect(await reloaded.translation("zh", "en", "雨。")).toBeUndefined();
  expect(await reloaded.translation("ja", "es", "雨。")).toBeUndefined();
  api.setToken("dev:bob");
  expect(await new ReadingStudyCache(repository(cache)).translation("ja", "en", "雨。")).toBeUndefined();
  await expect(first.saveTranslation("ja", "en", "秘密", "Secret")).rejects.toThrow("Account changed");
});

it("does not let storage failure prevent a successful online result", async () => {
  const cache = new Cache();
  vi.spyOn(cache, "get").mockRejectedValue(Error("storage denied"));
  vi.spyOn(cache, "put").mockRejectedValue(Error("quota"));
  const study = new ReadingStudyCache(repository(cache));
  expect(await study.translation("ja", "en", "雨")).toBeUndefined();
  expect(await study.saveTranslation("ja", "en", "雨", "Rain")).toBe(false);
});

it("never caches empty dictionary responses, and bounds saved entries", async () => {
  const study = new ReadingStudyCache(repository(new Cache()));
  await study.saveDictionary("ja", "unknown", { entries: [] } as never);
  expect(await study.dictionary("ja", "unknown")).toBeUndefined();
  const result = { entries: [{ readings: ["あめ"], senses: [] }] };
  for (let n = 0; n < 205; n++) await study.saveDictionary("ja", String(n), result as never);
  expect(await study.dictionary("ja", "0")).toBeUndefined();
  expect(await study.dictionary("ja", "204")).toEqual(result);
});

it("keeps enough sentence translations for a full episode while remaining bounded", async () => {
  const study = new ReadingStudyCache(repository(new Cache()));
  for (let n = 0; n < 505; n++) {
    await study.saveTranslation("ja", "en", `sentence ${n}`, `translation ${n}`);
  }
  expect(await study.translation("ja", "en", "sentence 0")).toBeUndefined();
  expect(await study.translation("ja", "en", "sentence 4")).toBeUndefined();
  expect(await study.translation("ja", "en", "sentence 5")).toBe("translation 5");
  expect(await study.translation("ja", "en", "sentence 504")).toBe("translation 504");
});
