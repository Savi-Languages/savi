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
  function localWords() {
    const data = new Map<string, unknown>();
    const store = {
      get: async (key: string) => data.get(key),
      put: async (key: string, row: unknown) => data.set(key, row),
    } as unknown as ReadingCache;
    return {
      data,
      open: (scope = "a", lang = "ja") => historyCache(store, scope, lang),
    };
  }
  const day = 86_400_000;
  const now = 100 * day;
  const heard = { id: "one", kind: "listening", at: now - day } as const;
  it("offers only recent local encounters in this language", async () => {
    const { open } = localWords();
    const cache = open();
    await cache.save("雨", [heard]);
    await cache.save("茶", [{ ...heard, kind: "reading", at: now }]);
    await cache.save("駅", [{ ...heard, kind: "lookup", at: now - 30 * day }]);
    await cache.save("future", [{ ...heard, at: now + 1 }]);
    await cache.save("old", [{ ...heard, at: now - 30 * day - 1 }]);
    for (const kind of ["echo", "reply", "rating"] as const)
      await cache.save(kind, [{ ...heard, kind }]);
    expect((await cache.practiceWords(now)).map((w) => w.term)).toEqual([
      "茶",
      "雨",
      "駅",
    ]);
    expect(await open("b").practiceWords(now)).toEqual([]);
    expect(await open("a", "es").practiceWords(now)).toEqual([]);
  });

  it("keeps local speaking separate through sync and clear", async () => {
    const { open, data } = localWords();
    const cache = open();
    await cache.save("雨", [heard]);
    const [word] = await cache.practiceWords(now);
    const record = () =>
      cache.updatePractice(word, "plan", "prompted", () => {}, now);
    const first = await record();
    expect(first.practice).toMatchObject({ prompted: 1, independent: 0 });
    await expect(record()).rejects.toThrow();
    await cache.save("雨", [heard]);
    expect(await open().practiceWords(now)).toEqual([first]);
    expect(await open().load("雨")).toEqual([heard]);
    const later = now + day;
    const started = await cache.updatePractice(
      first,
      "plan",
      "start",
      () => {},
      later,
    );
    expect(started.practice).toMatchObject({ prompted: 1, independent: 0 });
    const done = await cache.updatePractice(
      started,
      "plan",
      "independent",
      () => {},
      later,
    );
    expect(done.practice).toMatchObject({ prompted: 1, independent: 1 });
    expect(await open().load("雨")).toEqual([heard]);
    await cache.save("雨", [], later);
    expect(await cache.practiceWords(later)).toEqual([]);
    await expect(
      cache.updatePractice(done, "plan", "prompted", () => {}, later),
    ).rejects.toThrow();
    expect(JSON.stringify([...data.values()])).not.toContain("independent");
  });

  it("rejects stale, cross-account and premature practice saves", async () => {
    const { open } = localWords();
    const cache = open();
    await cache.save("雨", [heard]);
    const [word] = await cache.practiceWords(now);
    const changed = () => {
      throw Error("Account changed");
    };
    await expect(
      cache.updatePractice(word, "help", "prompted", changed, now),
    ).rejects.toThrow("Account changed");
    await expect(
      cache.updatePractice(word, "help", "independent", () => {}, now),
    ).rejects.toThrow();
    const first = await cache.updatePractice(
      word,
      "help",
      "prompted",
      () => {},
      now,
    );
    await expect(
      cache.updatePractice(first, "help", "start", () => {}, now + day - 1),
    ).rejects.toThrow();
    await cache.updatePractice(first, "help", "forget", () => {}, now);
    expect(await open().practiceWords(now)).toEqual([word]);
    expect(await cache.load("雨")).toEqual([heard]);
  });

  it("requires the original goal and exposure for unaided use", async () => {
    const cache = localWords().open();
    await cache.save("雨", [heard]);
    const [item] = await cache.practiceWords(now);
    const first = await cache.updatePractice(
      item,
      "plan",
      "prompted",
      () => {},
      now,
    );
    const pending = await cache.updatePractice(
      first,
      "plan",
      "start",
      () => {},
      now + day,
    );
    await expect(
      cache.updatePractice(pending, "help", "independent", () => {}, now + day),
    ).rejects.toThrow();
    await cache.save("雨", [{ ...heard, at: now + day + 1, kind: "lookup" }]);
    const [newer] = await cache.practiceWords(now + day + 1);
    await expect(
      cache.updatePractice(
        newer,
        "plan",
        "independent",
        () => {},
        now + day + 1,
      ),
    ).rejects.toThrow();
  });

  it("keeps self-checks during indexing until eviction", async () => {
    const cache = localWords().open();
    await cache.save("雨", [heard]);
    const [item] = await cache.practiceWords(now);
    const first = await cache.updatePractice(
      item,
      "plan",
      "prompted",
      () => {},
      now,
    );
    await cache.save("雨", [], null, true);
    expect(await cache.practiceWords(now)).toEqual([]);
    await cache.save("雨", [heard]);
    expect(await cache.practiceWords(now)).toEqual([first]);
    for (let i = 0; i < 24; i++) await cache.save(String(i), [heard]);
    await cache.save("雨", [heard]);
    expect(
      (await cache.practiceWords(now)).find((w) => w.term === "雨"),
    ).toEqual(item);
  });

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
