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
  it("keeps only newer checks after a clear and stale sync", async () => {
    const data = new Map();
    const store = {
      get: async (key: string) => data.get(key),
      put: async (key: string, value: unknown) => {
        data.set(key, value);
      },
    } as ReadingCache;
    const device = historyCache(store, "a", "ja");
    const check = {
      id: "first",
      at: 100,
      kind: "check",
      rating: 1,
      itemId: "line",
      direction: "listening",
    } as const;
    const echo = { id: "first", at: 100, kind: "encounter" } as const;
    expect(await device.save("雨", [echo, check, check])).toEqual([check]);
    const later = { ...check, id: "later", at: 201 };
    await device.record("雨", later);
    await device.record("雪", check);
    const peer = historyCache(store, "b", "ja");
    await peer.record("雨", check);
    expect(await device.save("雨", [], 200)).toEqual([later]);
    await device.save("雨", [check, echo], 50);
    await device.record("雨", { ...check, at: 200 });
    expect(await device.load("雨")).toEqual([later]);
    expect(await device.load("雪")).toEqual([check]);
    expect(await peer.load("雨")).toEqual([check]);
    await device.save("雨");
    for (let i = 0; i < 25; i++) await device.save("term-" + i, [echo]);
    const reopened = historyCache(store, "a", "ja");
    expect(await reopened.cutoff("雨")).toBe(200);
    expect(await reopened.save("雨", [check, echo])).toEqual([]);
    expect(await reopened.load("雨")).toBeUndefined();
    expect(await historyCache(store, "a", "es").cutoff("雨")).toBeUndefined();
  });

  it("keeps senses separate by meaning and language", () => {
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

  it("keeps one result after a listening check returns as a contact", () => {
    const check = {
      id: "a",
      kind: "check",
      at: 20,
      rating: 1,
      direction: "listening",
      itemId: "source-1",
    } as const;
    const contact: Evidence = { id: "a", at: 21, kind: "encounter" };
    for (const pair of [
      [check, contact],
      [contact, check],
    ]) {
      const result = timeline([...pair, ...pair]);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        at: 20,
        text: "Listening check · Missed",
        itemId: "source-1",
      });
    }
  });

  it("rejects unidentifiable events and invalid dates", () => {
    expect(
      timeline([
        { id: "", kind: "reading", at: 123 },
        { id: "bad", kind: "listening", at: Number.MAX_SAFE_INTEGER },
        { id: "reply", kind: "reply", at: 1 },
      ]).map((event) => event.id),
    ).toEqual(["reply"]);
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

  it("limits offline history and forgets one word", async () => {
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

  it("merges offline grades without keeping private lines", async () => {
    const rows = new Map();
    const store = {
      get: async (key: string) => rows.get(key),
      put: async (key: string, row: unknown) => {
        rows.set(key, row);
      },
    } as ReadingCache;
    const cache = historyCache(store, "one", "ja");
    const grade = {
      id: "check",
      itemId: "target",
      at: 200,
      rating: 1,
      direction: "listening",
      kind: "check",
      meaning: "private gloss",
      lineText: "private quote",
      episodeTitle: "private recording",
    } as const;
    const old: Evidence = { id: "g", at: 100, kind: "rating", rating: 4 };
    await cache.save("駅", [old]);
    await cache.record("駅", grade);
    await cache.record("駅", grade);
    expect(await cache.load("駅")).toHaveLength(2);
    expect(await historyCache(store, "two", "ja").load("駅")).toBeUndefined();
    expect(await historyCache(store, "one", "zh").load("駅")).toBeUndefined();
    const fresh: Evidence[] = [
      { id: "check", at: 201, kind: "encounter" },
      { id: "heard", at: 202, kind: "listening" },
      old,
      old,
    ];
    await cache.save("駅", fresh);
    const merged = await cache.save("駅", fresh);
    expect(merged.map((e) => e.kind)).toEqual(["listening", "check", "rating"]);
    expect(merged[1]).toMatchObject({ itemId: "target", rating: 1, at: 200 });
    expect(JSON.stringify([...rows])).not.toContain("private");
    for (let n = 0; n < 25; n++) await cache.save(String(n), [old]);
    expect(await cache.load("駅")).toEqual([merged[1]]);
    await cache.save("駅", []);
    expect(await cache.load("駅")).toHaveLength(1);
    await cache.save("駅");
    expect(await cache.load("駅")).toBeUndefined();
  });
});
