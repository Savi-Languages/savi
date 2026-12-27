// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import { learnerKey, observe } from "../lib/localEvidence";
import { scoreForecast } from "../lib/calibration";
import type { WordListRow } from "../lib/types";
import StudyCoverage from "./StudyCoverage";
import WordEstimates from "./WordEstimates";

beforeEach(() => {
  api.setToken("dev:one");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.setToken("");
  localStorage.clear();
});

it("keeps missing skills blank when only one was practiced", async () => {
  vi.spyOn(api, "getSettings").mockRejectedValue(Error("offline"));
  observe(learnerKey(), ["仕事"], "production", "good");
  const word = { lemma: "仕事", bucket: "new" } as WordListRow;
  render(<WordEstimates word={word} />);
  expect(await screen.findByText("Estimated recall")).toBeTruthy();
  expect(screen.getAllByText("No evidence yet")).toHaveLength(2);
  expect(screen.getByText(/83%/)).toBeTruthy();
});

it("loads coverage on demand and keeps random checks separate", async () => {
  const buckets = vi.spyOn(api, "wordsBuckets").mockResolvedValue({
    buckets: { 学校: "known" },
  });
  vi.spyOn(api, "wordsList").mockResolvedValue({
    words: [],
    total: 0,
    offset: 0,
    limit: 200,
    generatedAt: 1,
  });
  for (let i = 0; i < 20; i++) {
    scoreForecast(
      learnerKey(),
      {
        channel: "reading",
        holdout: true,
        raw: 0.9,
        adjusted: 0.8,
      },
      true,
    );
  }
  render(<StudyCoverage />);
  expect(buckets).not.toHaveBeenCalled();
  const summary = screen.getByText("Vocabulary progress and recall");
  fireEvent.click(summary);
  expect(await screen.findByText(/1 of 499 known/)).toBeTruthy();
  expect(screen.getByText(/Random check · 20 attempts/)).toBeTruthy();
  expect(screen.getByText(/0.040 adjusted · 0.010 original/)).toBeTruthy();
  expect(screen.getAllByText(/20 more scheduled attempts/)).toHaveLength(2);
});
