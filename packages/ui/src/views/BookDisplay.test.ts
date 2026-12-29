import { it, expect } from "vitest";
import { sortShelf } from "./BookDisplay";
import { emptyReadingProgress, type ReadingSummary } from "../lib/reading";

function book(id: string, title: string): ReadingSummary {
  return {
    id,
    title,
    author: "",
    lang: "ja",
    sentenceCount: 10,
    durationMs: null,
    version: 1,
    updatedAtMs: 1,
    progress: emptyReadingProgress(),
  };
}

it("orders equal titles consistently and puts missing levels last", () => {
  const books = [
    book("z", "AAA"),
    book("b", "N5 10"),
    book("a", "N5 10"),
    book("d", "N5 2"),
    book("c", "N1"),
  ];
  expect(sortShelf(books, "Level").map((b) => b.id)).toEqual([
    "d",
    "a",
    "b",
    "c",
    "z",
  ]);
  for (const order of [
    "Level",
    "Title",
    "Recently opened",
    "Progress",
  ] as const) {
    const a = sortShelf([...books], order);
    const b = sortShelf([...books].reverse(), order);
    expect(a).toEqual(b);
  }
});

it("uses recent reads, completed books and listening progress", () => {
  const books = [book("a", "Alpha"), book("b", "Beta"), book("c", "Gamma")];
  books[0].progress.lastReadAtMs = 100;
  books[1].progress.finished = true;
  books[2].durationMs = 8000;
  books[2].progress.audioMs = 5000;
  expect(sortShelf(books, "Progress").map((b) => b.id)).toEqual([
    "b",
    "c",
    "a",
  ]);
  expect(sortShelf(books, "Recently opened")[0].id).toBe("a");
});

it("puts finished books before offsets past the final cue", () => {
  const played = book("a", "Alpha");
  played.durationMs = 4000;
  played.progress.audioMs = 4900;
  const done = book("b", "Beta");
  done.progress.finished = true;
  expect(sortShelf([played, done], "Progress")[0]).toBe(done);
});
