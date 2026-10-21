import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

async function bundledFetch(input: string | URL | Request) {
  const name = basename(new URL(String(input), "http://localhost").pathname);
  const bytes = await readFile(new URL(`../assets/japanese-definitions/${name}`, import.meta.url));
  return new Response(bytes);
}
beforeEach(() => { vi.resetModules(); vi.stubGlobal("fetch", vi.fn(bundledFetch)); });
afterEach(() => vi.unstubAllGlobals());

it("loads actual Japanese definitions and written aliases without mixing homophones", async () => {
  const { lookupJapaneseDefinition } = await import("./japaneseDefinitions");
  const result = await lookupJapaneseDefinition("帰る（かえる）");
  expect(result.some(e => e.glosses.some(g => g.includes("元の場所に戻る")))).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(/卵から|両生類|買うこと/);
  expect(result.every(e => e.word === "かえる")).toBe(true);
  await lookupJapaneseDefinition("帰る");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect((await lookupJapaneseDefinition("任命"))[0].glosses.join()).toContain("職につくよう命ずる");
  expect((await lookupJapaneseDefinition("秩序"))[0].glosses).toContain("物事の正しい順序。");
  expect(JSON.stringify(await lookupJapaneseDefinition("見る"))).not.toMatch(/病人|患者/);
  expect(JSON.stringify(await lookupJapaneseDefinition("診る"))).toContain("患者");
  expect(JSON.stringify(await lookupJapaneseDefinition("変える"))).not.toContain("交換して～する");
  expect(JSON.stringify(await lookupJapaneseDefinition("換える"))).toContain("交換して～する");
  expect(await lookupJapaneseDefinition("存在しない辞書テスト単語")).toEqual([]);
});

it("rejects corrupted assets and allows a successful retry", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response("corrupted"));
  const { lookupJapaneseDefinition } = await import("./japaneseDefinitions");
  await expect(lookupJapaneseDefinition("帰る")).rejects.toThrow("integrity");
  expect(await lookupJapaneseDefinition("帰る")).not.toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(2);
});
