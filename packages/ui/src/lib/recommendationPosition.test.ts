// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { api } from "./instances";
import { ReadingRepository, readingAccountScope } from "./readingRepository";
import { Cache, doc } from "./readingRepository.testFixtures";
import { emptyReadingProgress, readingSummary } from "./reading";

afterEach(() => api.setToken(""));

it("samples local text at the position displayed from the shelf", async () => {
  api.setToken("dev:sample");
  const scope = readingAccountScope();
  const cache = new Cache();
  const record = {
    document: {
      ...doc,
      lang: "en",
      sentences: Array.from({ length: 40 }, (_, i) => ({
        text: i < 20 ? "tea" : "rain",
        startMs: i * 1000,
        endMs: i * 1000 + (i < 20 ? 1000 : 500),
      })),
    },
    progress: emptyReadingProgress(),
    version: 1,
    updatedAtMs: 10,
  };
  await cache.put("account:" + scope + ":book:" + doc.id, {
    record,
    pending: false,
  });
  const latest = readingSummary({
    ...record,
    version: 2,
    updatedAtMs: 20,
    progress: { ...record.progress, sentence: 20 },
  });
  const calls: string[] = [];
  const repo = new ReadingRepository(scope, cache, async <T>(path: string) => {
    calls.push(path);
    return { books: [latest] } as T;
  });
  const [shelf] = (await repo.list()).books;
  expect(shelf.progress.sentence).toBe(20);
  const sample = (at?: number) => repo.recommendationSample(doc.id, at);
  expect(await sample()).toEqual({ words: new Set(["tea"]), speed: 60 });
  expect(await sample(shelf.progress.sentence)).toEqual({
    words: new Set(["rain"]),
    speed: 120,
  });
  for (const invalid of [-1, 1.5, 40, NaN]) {
    expect((await sample(invalid)).words.size).toBe(0);
  }
  api.setToken("dev:other");
  expect((await sample(20)).words.size).toBe(0);
  expect(calls).toEqual([""]);
});
