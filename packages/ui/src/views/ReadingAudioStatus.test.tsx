// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ReadingAudioStatus from "./ReadingAudioStatus";
import { ReadingRepository } from "../lib/readingRepository";
import { emptyReadingProgress, type ReadingSummary } from "../lib/reading";

afterEach(cleanup);
const book: ReadingSummary = {
  id: "book",
  title: "Book",
  author: "",
  lang: "ja",
  sentenceCount: 1,
  durationMs: 3000,
  progress: { ...emptyReadingProgress(), audioFileId: "drive-file" },
  version: 1,
  updatedAtMs: 1,
};
function repository(has: () => Promise<boolean>) {
  return new ReadingRepository("test", {
    has,
    get: async <T,>() => undefined as T | undefined,
    put: async () => {},
    all: async <T,>() => [] as T[],
  });
}
it(
  "labels a Drive link without claiming " + "the audio is stored locally",
  async () => {
    render(
      <ReadingAudioStatus
        repository={repository(async () => false)}
        book={book}
      />,
    );
    expect(await screen.findByText("Audio linked from Drive")).toBeTruthy();
  },
);
it("prefers the on-device copy over its remote link", async () => {
  render(
    <ReadingAudioStatus
      repository={repository(async () => true)}
      book={book}
    />,
  );
  expect(await screen.findByText("Audio on this device")).toBeTruthy();
});
it("does not misreport a storage error as missing audio", async () => {
  render(
    <ReadingAudioStatus
      repository={repository(async () => {
        throw Error("storage blocked");
      })}
      book={book}
    />,
  );
  expect(await screen.findByText("Audio status unavailable")).toBeTruthy();
  expect(screen.queryByText("Audio needed")).toBeNull();
});
