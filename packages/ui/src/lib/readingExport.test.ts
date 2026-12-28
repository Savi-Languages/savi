import { expect, it } from "vitest";
import type { ReadingRecord } from "./reading";
import { readingFile } from "./readingExport";

const book: ReadingRecord = {
  document: {
    id: "one",
    author: "",
    lang: "ja",
    title: "雨/海",
    sentences: [
      { text: "雨。", startMs: 0 },
      { text: "海。", startMs: 900 },
    ],
  },
  progress: {
    bookmarks: [1],
    audioFileId: "private-id",
    sentence: 0,
    audioMs: 0,
    archived: false,
    finished: false,
  },
  version: 1,
  updatedAtMs: 0,
};
const saved = new Map([[1, "Sea."]]);

it("keeps bookmark and translation choices independent", async () => {
  const text = (marks: boolean, lines?: Map<number, string>) =>
    readingFile(book, false, marks, lines).blob.text();
  expect(await text(false)).toBe("雨。\n海。");
  expect(await text(true)).toBe("雨。\n[Saved] 海。");
  expect(await text(false, saved)).toBe("雨。\n海。\nSea.");
  expect(await text(true, saved)).toBe("雨。\n[Saved] 海。\nSea.");
});

it("preserves timing and excludes device progress from JSON", async () => {
  const file = readingFile(book, true, true, saved);
  expect(file.filename).toBe("雨_海.json");
  expect(JSON.parse(await file.blob.text())).toEqual({
    ...book.document,
    bookmarks: [1],
    englishTranslations: { 1: "Sea." },
  });
  const original = readingFile(book, true, false);
  expect(JSON.parse(await original.blob.text())).toEqual(book.document);
});
