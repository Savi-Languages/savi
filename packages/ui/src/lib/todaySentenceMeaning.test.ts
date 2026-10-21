import { beforeEach, expect, it, vi } from "vitest";
import { api } from "./instances";
import { todayScope } from "./todayReviewClient";
import { createTodaySentenceMeaningLoader, loadTodaySentenceMeaning } from "./todaySentenceMeaning";
import type { TranslateResponse } from "./types";

beforeEach(() => { vi.restoreAllMocks(); api.setToken("dev:alice"); });
function cache() {
  const rows = new Map<string, string>();
  return {
    translation: vi.fn(async (...key: string[]) => rows.get(JSON.stringify(key))),
    saveTranslation: vi.fn(async (source: string, target: string, sentence: string, value: string) => {
      rows.set(JSON.stringify([source, target, sentence]), value); return true;
    }),
  };
}
it("translates the full source sentence once, then reuses its saved meaning across loaders", async () => {
  const saved = cache(), translate = vi.spyOn(api, "translate").mockResolvedValue({ text: "I have to go home now.", provider: "deepl" });
  const scope = todayScope(), load = createTodaySentenceMeaningLoader(scope, saved);
  expect(await Promise.all([load("ja", "もう帰らなきゃ。"), load("ja", "もう帰らなきゃ。")]))
    .toEqual(["I have to go home now.", "I have to go home now."]);
  expect(translate).toHaveBeenCalledTimes(1);
  expect(translate).toHaveBeenCalledWith("もう帰らなきゃ。", "en", "ja");
  await createTodaySentenceMeaningLoader(scope, saved)("ja", "もう帰らなきゃ。");
  expect(translate).toHaveBeenCalledTimes(1);
  await load("ja", "彼は帰った。");
  expect(translate).toHaveBeenCalledTimes(2);
});
it("does not send a sentence under a different account after a slow cache read", async () => {
  const saved = cache(); let done!: (value: undefined) => void;
  saved.translation.mockImplementationOnce(() => new Promise(resolve => { done = resolve; }));
  const translate = vi.spyOn(api, "translate");
  const request = createTodaySentenceMeaningLoader(todayScope(), saved)("ja", "秘密。");
  api.setToken("dev:bob"); done(undefined);
  await expect(request).rejects.toThrow("account changed");
  expect(translate).not.toHaveBeenCalled();
});
it("does not save a late translation after the account changes", async () => {
  const saved = cache(); let done!: (value: TranslateResponse) => void;
  const translate = vi.spyOn(api, "translate").mockImplementationOnce(() => new Promise(resolve => { done = resolve; }));
  const request = createTodaySentenceMeaningLoader(todayScope(), saved)("ja", "秘密。");
  await vi.waitFor(() => expect(translate).toHaveBeenCalled());
  api.setToken("dev:bob"); done({ text: "Secret.", provider: "deepl" });
  await expect(request).rejects.toThrow("account changed");
  expect(saved.saveTranslation).not.toHaveBeenCalled();
});
it("keeps English source sentences as-is and never translates a missing sentence", async () => {
  const translate = vi.spyOn(api, "translate"), load = createTodaySentenceMeaningLoader(todayScope(), cache());
  expect(await load("en-US", "Time to go home.")).toBe("Time to go home.");
  await expect(load("ja", "  ")).rejects.toThrow("sentence");
  expect(translate).not.toHaveBeenCalled();
});
it("rejects asynchronously when signed out before a new loader is created", async () => {
  const scope = todayScope(); api.setToken("");
  let request: Promise<string> | undefined;
  expect(() => { request = loadTodaySentenceMeaning(scope, "ja", "帰る。"); }).not.toThrow();
  await expect(request).rejects.toThrow("account changed");
});
