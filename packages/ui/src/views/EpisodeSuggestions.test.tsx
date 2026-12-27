// @vitest-environment jsdom
import { expect, it, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { LibraryEpisode } from "../lib/driveLibrary";
import EpisodeSuggestions from "./EpisodeSuggestions";
const stubs = vi.hoisted(() => ({ save: vi.fn(), pick: vi.fn() }));
vi.mock("../lib/instances", () => ({ api: { getSettings: async () => ({}) } }));
vi.mock("../lib/accountSubject", () => ({ guardAccount: () => () => {} }));
vi.mock("../lib/watchReview", () => ({
  watchReviewRequest: async () => ({ items: [] }),
}));
vi.mock("../lib/audioSource", () => ({
  resolveSidecar: async () => ({ lines: [{}, {}] }),
}));
vi.mock("../lib/localEvidence", () => ({
  evidenceReader: () => () => undefined,
}));
vi.mock("../lib/calibration", () => ({ readCalibration: () => undefined }));
vi.mock("../lib/placement", () => ({
  placementKey: "placement",
  readPlacement: () => undefined,
}));
vi.mock("../lib/episodeSuggestions", () => ({
  loadStudyTerms: async () => [],
  episodeSuggestions: stubs.pick,
}));
vi.mock("../lib/vocabularySetup", () => ({
  studyVocabulary: async () => ({ buckets: {} }),
}));
vi.mock("../lib/readingStudy", () => ({
  saveReadingTarget: stubs.save,
  listeningReviewItem: (
    _a: unknown,
    _b: unknown,
    _c: unknown,
    _d: unknown,
    i: number,
    token: { text: string },
  ) => ({ focus: token.text, id: String(i) }),
}));
afterEach(cleanup);
it(
  "requires explicit generation " + "and retries only unfinished admissions",
  async () => {
    stubs.pick.mockReturnValue([
      { word: "旅行", index: 0 },
      { word: "学校", index: 1 },
    ]);
    stubs.save
      .mockImplementationOnce(async (a) => a)
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async (a) => a);
    render(
      <EpisodeSuggestions
        episode={{ title: "Sample" } as LibraryEpisode}
        initialCount={10}
        onSaved={() => {}}
      />,
    );
    expect(
      screen.getByRole("button", { name: "10" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(stubs.pick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    fireEvent.click(screen.getByRole("button", { name: "Generate cards" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry remaining cards" }),
    );
    await screen.findByText("Added to review");
    expect(stubs.pick.mock.calls[0][3].passageLimit).toBe(5);
    expect(
      stubs.save.mock.calls.map(([item, admit]) => [item.focus, admit]),
    ).toEqual([
      ["旅行", true],
      ["学校", true],
      ["学校", true],
    ]);
  },
);
