import { describe, expect, it, vi } from "vitest";
import type { ReadingCache } from "./readingRepository";
import type { WatchReviewItem } from "./watchReview";
import {
  historyGroups,
  timeline,
  historyCache,
  historyLine,
  type Evidence,
} from "./wordHistory";

const mocks = vi.hoisted(() => ({
  cachedDocument: vi.fn(),
  scope: "a",
}));
vi.mock("./readingRepository", () => ({
  readingAccountScope: () => mocks.scope,
  ReadingRepository: class {
    scope = "a";
    cachedDocument = mocks.cachedDocument;
  },
  withReadingLock: (_key: string, fn: () => Promise<void>) => fn(),
}));
vi.mock("./recordingSources", () => ({ recordingSources: vi.fn() }));
vi.mock("./instances", () => ({ daemonApi: {} }));

const item = {
  id: "record",
  lang: "en",
  focus: "bank",
  meaning: "river bank",
  episodeId: "reading:11223344-1122-1122-1122-112233445566:0",
  lineText: "Near the bank",
} as WatchReviewItem;

describe("word history", () => {
  it("keeps senses with identical timestamps and excludes other languages", () => {
    const items = [
      item,
      item,
      { ...item, meaning: "financial institution" },
      { ...item, meaning: "" },
      { ...item, lang: "es" },
    ];
    expect(historyGroups(items, "bank", "en").map((g) => g.length)).toEqual([
      1, 1, 1,
    ]);
  });

  it("compares ratings only in the same sense and direction", () => {
    const grade: Evidence = {
      id: "g",
      kind: "rating",
      at: 1,
      rating: 1,
      sense: "river",
      direction: "production",
    };
    const next = { ...grade, id: "h", at: 172800001, rating: 3 };
    const result = timeline([
      next,
      next,
      grade,
      { ...grade, id: "c", at: 90000000, sense: "money" },
      { ...grade, id: "d", at: 96000000, direction: "comprehension" },
      { id: "e", at: 99000000, kind: "reply" },
      { id: "f", at: 1, kind: "listening" },
    ]);
    expect(result).toHaveLength(6);
    expect(result[0].text).toContain("2d since previous rating");
    expect(
      result.filter((e) => e.text.includes("Earlier timing")),
    ).toHaveLength(3);
    expect(result.find((e) => e.id === "e")?.text).toEqual("Used in a reply");
    expect(result.find((e) => e.id === "f")?.text).toEqual("Heard");
  });

  it("conceals missing, changed and cross-account lines", async () => {
    const doc = { lang: "en", sentences: [{ text: item.lineText }] };
    mocks.cachedDocument.mockResolvedValueOnce(doc);
    expect(await historyLine(item)).toBe(true);
    expect(await historyLine(item)).toBe(false);
    mocks.cachedDocument.mockResolvedValueOnce(doc);
    expect(await historyLine({ ...item, lineText: "Old" })).toBe(false);
    mocks.cachedDocument.mockResolvedValueOnce(doc);
    mocks.scope = "b";
    expect(await historyLine(item)).toBe(false);
    mocks.scope = "a";
  });

  it("bounds the offline cache, excludes source text and forgets one word", async () => {
    const rows = new Map();
    const store = {
      get: async (key: string) => rows.get(key),
      put: async (key: string, row: unknown) => {
        rows.set(key, row);
      },
    } as ReadingCache;
    const cache = historyCache(store, "a", "ja");
    const event = {
      id: "x",
      at: 123,
      kind: "reading",
      lineText: "private",
    } as const;
    for (let n = 0; n < 25; n++) await cache.save(String(n), [event]);
    expect(await cache.load("0")).toBeUndefined();
    expect(JSON.stringify(await cache.load("24"))).not.toContain("private");
    expect(await historyCache(store, "b", "ja").load("24")).toBeUndefined();
    expect(await historyCache(store, "a", "es").load("24")).toBeUndefined();
    await cache.save("24");
    expect(await cache.load("24")).toBeUndefined();
    expect(await cache.load("23")).toHaveLength(1);
  });
});
