import { expect, it } from "vitest";
import {
  parseReadingImport,
  portableReadingJson,
  type ReadingRecord,
} from "./reading";
import { readingFile } from "./readingExport";

const book: ReadingRecord = {
  document: {
    id: "11111111-1111-4111-8111-111111111111",
    author: "",
    lang: "ja",
    title: "雨/海",
    sentences: [
      { text: "雨。", startMs: 0, endMs: 900 },
      { text: "海。", startMs: 900, endMs: 2000 },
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

for (const marks of [false, true]) {
  for (const english of [false, true]) {
    it(`portable JSON, marks=${marks}, English=${english}`, async () => {
      const file = readingFile(book, true, marks, english ? saved : undefined);
      expect(file.filename).toBe("雨_海.json");
      expect(file.mime).toBe("application/json");
      const text = await file.blob.text();
      expect(JSON.parse(text)).toEqual({
        title: book.document.title,
        author: "",
        lang: "ja",
        sentences: book.document.sentences,
        ...(marks && { bookmarks: [1] }),
        ...(english && { englishTranslations: { 1: "Sea." } }),
      });
      const copy = parseReadingImport(file.filename, text, "en");
      expect(copy).toEqual({ ...book.document, id: expect.any(String) });
      expect(copy.id).not.toBe(book.document.id);
    });
  }
}

it("keeps capture restrictions and cues without device IDs", async () => {
  const origin = "device-capture";
  const chapters = [{ title: "Morning", sentence: 0 }];
  const sourceCue = { index: 7, startMs: 3200, endMs: 4100 };
  const words = [{ text: "雨", reading: "あめ", startMs: 0, endMs: 720 }];
  const furigana = [{ word: "雨", reading: "あめ" }];
  const sentence = {
    ...book.document.sentences[0],
    sourceCue,
    words,
    furigana,
  };
  const record: ReadingRecord = {
    ...book,
    document: {
      ...book.document,
      chapters,
      sentences: [sentence, book.document.sentences[1]],
      source: {
        kind: "episode",
        episodeId: "private-episode",
        episodeKey: "private-key",
        captureId: "private-capture",
        showKey: "private-show",
        showTitle: "Private show",
        audioMd5: "a".repeat(32),
        sidecarHash: "b".repeat(64),
        transcriptHash: "c".repeat(64),
        adapterVersion: 1,
        transcriptScope: "captured-only",
        audioCoverage: "partial",
      },
    },
  };
  const before = structuredClone(record);
  const file = readingFile(record, true, false);
  const text = await file.blob.text();
  expect(JSON.parse(text)).toEqual({
    title: record.document.title,
    author: "",
    lang: "ja",
    origin,
    chapters,
    sentences: [sentence, book.document.sentences[1]],
  });
  expect(JSON.parse(text)).toEqual(
    JSON.parse(portableReadingJson(record.document)),
  );
  expect(record).toEqual(before);
  for (const raw of [text, JSON.stringify(record.document)]) {
    const copy = parseReadingImport(file.filename, raw, "en");
    expect(copy.id).not.toBe(record.document.id);
    expect(copy.origin).toBe(origin);
    expect(copy.source).toBeUndefined();
    expect(copy.sentences).toEqual(record.document.sentences);
    expect(copy.chapters).toEqual(chapters);
    const second = readingFile({ ...book, document: copy }, true, true, saved);
    expect(JSON.parse(await second.blob.text())).toEqual({
      ...JSON.parse(text),
      bookmarks: [1],
      englishTranslations: { 1: "Sea." },
    });
  }
});

it("removes unknown chapter and pronunciation fields", async () => {
  const doc = parseReadingImport(
    "legacy.json",
    JSON.stringify({
      title: "Chapter",
      chapters: [{ title: "One", sentence: 0, captureId: "private-chapter" }],
      sentences: [
        {
          text: "雨。",
          furigana: [
            { word: "雨", reading: "あめ", audioFileId: "private-audio" },
          ],
        },
      ],
    }),
    "ja",
  );
  const file = readingFile({ ...book, document: doc }, true, false);
  for (const json of [portableReadingJson(doc), await file.blob.text()]) {
    expect(json).not.toContain("private-");
    expect(JSON.parse(json).sentences[0].furigana).toEqual([
      { word: "雨", reading: "あめ" },
    ]);
  }
});
