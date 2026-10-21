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

it("adds Japanese definitions opt-in without losing existing saved choices", () => {
  localStorage.setItem("savi.today.cardDisplay.v1:a", JSON.stringify({ front: { audio: false }, back: { kanji: false } }));
  const prefs = readTodayCardDisplay("a");
  expect(prefs.back.japaneseDefinition).toBe(false);
  expect(prefs.front.audio).toBe(false);
  expect(prefs.back.kanji).toBe(false);
  saveTodayCardDisplay("a", { ...prefs, back: { ...prefs.back, japaneseDefinition: true } });
  expect(readTodayCardDisplay("a").back.japaneseDefinition).toBe(true);
  expect(readTodayCardDisplay("b").back.japaneseDefinition).toBe(false);
});

it("enables sentence meaning on existing card backs and preserves a saved opt-out", () => {
  localStorage.setItem("savi.today.cardDisplay.v1:a", JSON.stringify({ back: { sentence: false, kanji: false } }));
  const prefs = readTodayCardDisplay("a");
  expect(prefs.back.sentenceMeaning).toBe(true);
  expect(prefs.back.sentence).toBe(false);
  expect(prefs.back.kanji).toBe(false);
  saveTodayCardDisplay("a", { ...prefs, back: { ...prefs.back, sentenceMeaning: false } });
  expect(readTodayCardDisplay("a").back.sentenceMeaning).toBe(false);
  expect(readTodayCardDisplay("b").back.sentenceMeaning).toBe(true);
});
