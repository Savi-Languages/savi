// @vitest-environment jsdom
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import {
  caption,
  ListeningCaptions,
  CaptionOptions,
  useCaptionMode,
} from "./ListeningCaptions";
import type { AnnotatedToken } from "../lib/types";
const line = {
  index: 1,
  text: "雨、雪",
  startMs: 1000,
  endMs: 2000,
  sourceStartMs: 0,
};
const tokens: AnnotatedToken[] = [
  { text: "雨", lemma: "雨", bucket: "known" },
  { text: "、" },
  { text: "雪", lemma: "雪", bucket: "new" },
];
afterEach(() => {
  cleanup();
  localStorage.clear();
});
it("uses media time across pauses, speed changes and seeks", () => {
  expect(caption("later", line, 1300)).toBe("");
  expect(caption("later", line, 1300)).toBe("");
  expect(caption("later", line, 1600)).toBe(line.text);
  expect(caption("later", line, 1200)).toBe("");
  expect(caption("fade", line, 1250, tokens)).toBe(line.text);
  expect(caption("fade", line, 1900, tokens)).toBe("…、雪");
});
it("requires matching annotation and defaults to complete captions", () => {
  expect(caption("full", line, 1300, tokens)).toBe(line.text);
  expect(caption("hints", line, 1300, tokens)).toBe("…、雪");
  expect(caption("hints", line, 1300, [...tokens].reverse())).toBe(line.text);
  expect(caption("hints", line, 1300)).toBe(line.text);
  expect(
    caption("hints", line, 1300, [
      tokens[0],
      tokens[1],
      { text: "雪", lemma: "雪" },
    ]),
  ).toBe(line.text);
});
it("reveals only one cue and keeps its translation hidden until then", () => {
  const read = vi.fn();
  function View({ id = 1, user = "a" }: { id?: number; user?: string }) {
    const control = useCaptionMode(user);
    return (
      <>
        <CaptionOptions control={control} />
        <ListeningCaptions
          key={id}
          control={control}
          lang="ja"
          line={line}
          now={1100}
          translation="rain"
          read={read}
        />
      </>
    );
  }
  const { rerender } = render(<View />);
  fireEvent.click(screen.getByText("Delayed"));
  expect(screen.queryByText(/rain/)).toBeNull();
  fireEvent.click(screen.getByText("Reveal line"));
  expect(screen.getByText(/rain/)).toBeTruthy();
  expect(screen.getByText(/1 manual reveals/)).toBeTruthy();
  rerender(<View id={2} />);
  expect(screen.queryByText(/rain/)).toBeNull();
  fireEvent.click(screen.getByText("Open transcript"));
  expect(read).toHaveBeenCalledOnce();
  rerender(<View user="b" />);
  expect(screen.getByText("Full").getAttribute("aria-pressed")).toBe("true");
});
