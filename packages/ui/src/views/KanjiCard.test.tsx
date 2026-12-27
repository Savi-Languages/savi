// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import source from "../../../../crates/savi-study/src/data/rtk-kanji.json";
import sequence from "../coast/rtk-order.txt?raw";
import KanjiCard from "./KanjiCard";

afterEach(cleanup);
it(
  "keeps frame numbers in sync with " +
    "the source deck without shipping its stories",
  () => {
    const frames = Array.from(sequence.replace(/\s/g, ""));
    expect(new Set(frames).size).toBe(frames.length);
    expect(frames).toEqual(source.entries.map(({ k }) => k));
  },
);
it("shows a frame, level and readings only where available", () => {
  const { rerender } = render(
    <KanjiCard kanji="鏡" keyword="mirror" kun={["かがみ"]} />,
  );
  expect(screen.getByText("RTK #522")).toBeTruthy();
  expect(screen.getByText(/^JLPT N[1-5]$/)).toBeTruthy();
  expect(screen.getByText("かがみ")).toBeTruthy();
  rerender(<KanjiCard kanji="分" />);
  expect(screen.getByText("JLPT N5")).toBeTruthy();
  rerender(<KanjiCard kanji="𠮷" />);
  expect(screen.queryByText(/RTK|JLPT|Kun’yomi/)).toBeNull();
});
