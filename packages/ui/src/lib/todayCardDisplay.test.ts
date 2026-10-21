// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { readTodayCardDisplay, saveTodayCardDisplay } from "./todayCardDisplay";
beforeEach(() => { const stored = new Map<string, string>(); vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
  }); });
it("keeps front hints off, back context on, and never changes legacy preferences", () => {
  localStorage.setItem("savi.reviewCardDisplay", JSON.stringify({ kanji: false }));
  const prefs = readTodayCardDisplay("a");
  expect(prefs.front.sentence).toBe(false);
  expect(prefs.back.sentence).toBe(true);
  expect(prefs.back.furigana).toBe(true);
  saveTodayCardDisplay("a", { ...prefs, front: { ...prefs.front, sentence: true }, back: { ...prefs.back, kanji: false } });
  expect(readTodayCardDisplay("a").front.sentence).toBe(true);
  expect(readTodayCardDisplay("a").back.kanji).toBe(false);
  expect(readTodayCardDisplay("b").front.sentence).toBe(false);
  expect(localStorage.getItem("savi.reviewCardDisplay")).toBe('{"kanji":false}');
});
it("ignores malformed saved values and still works when persistence is unavailable", () => {
  saveTodayCardDisplay("a", { front: { sentence: "yes" }, back: null } as never);
  expect(readTodayCardDisplay("a").front.sentence).toBe(false);
  expect(readTodayCardDisplay("a").back.sentence).toBe(true);
});
