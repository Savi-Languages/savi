import { expect, it } from "vitest";
import { ReadingLexicon } from "./readingLexicon";
import {
  buildReadingLexiconPages,
  PagedReadingLexicon,
} from "./readingLexiconPages";

it("reopens only the needed dictionary page and preserves ranked meanings", async () => {
  const terms = ["屋根", "屋根裏", "雨", "𠮷野", "屋", "𠮷"];
  const original = new ReadingLexicon({
    version: 1,
    lang: "ja",
    forms: {
      屋根: [0],
      屋根裏: [1, 0],
      雨: [2],
      𠮷野: [3, 2],
      屋: [4],
      𠮷: [5],
    },
    entries: terms.map((term) => ({
      kanji: [term],
      readings: [term],
      senses: [{ pos: ["noun"], glosses: [term] }],
    })),
  });
  const pages = await buildReadingLexiconPages(original);
  const paged = new PagedReadingLexicon(pages);
  for (const term of [...terms, "なし", "", "constructor"]) {
    expect(await paged.lookup(term)).toEqual(original.lookup(term));
    expect(await paged.longest(term + "の本")).toEqual(
      original.longest(term + "の本"),
    );
  }
  // Damage a single compressed page. A lookup in another page must still work.
  const badPage = "屋".codePointAt(0)! % pages.ends.length;
  const start = pages.ends[badPage - 1] ?? 0;
  const damaged = new PagedReadingLexicon({
    ...pages,
    data: new Blob([
      pages.data.slice(0, start),
      new Uint8Array([0]),
      pages.data.slice(start + 1),
    ]),
  });
  expect(await damaged.lookup("雨")).toEqual(original.lookup("雨"));
  await expect(damaged.lookup("屋根")).rejects.toThrow();
  expect(() => new PagedReadingLexicon({ ...pages, ends: [] })).toThrow();
});
