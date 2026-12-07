// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ReadingAudioStatus from "./ReadingAudioStatus";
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
it(
  "labels a Drive link without claiming " + "the audio is stored locally",
  () => {
    render(<ReadingAudioStatus localAudio={new Set()} book={book} />);
    expect(screen.getByText("Audio linked from Drive")).toBeTruthy();
  },
);
it("prefers the on-device copy over its remote link", () => {
  render(<ReadingAudioStatus localAudio={new Set([book.id])} book={book} />);
  expect(screen.getByText("Audio on this device")).toBeTruthy();
});
it("does not misreport a storage error as missing audio", () => {
  render(<ReadingAudioStatus localAudio="error" book={book} />);
  expect(screen.getByText("Audio status unavailable")).toBeTruthy();
  expect(screen.queryByText("Audio needed")).toBeNull();
});
