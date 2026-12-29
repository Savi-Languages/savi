// @vitest-environment jsdom
import { expect, it, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { LibraryEpisode } from "../lib/driveLibrary";
import type { WatchReviewItem } from "../lib/watchReview";
import EpisodeSuggestions from "./EpisodeSuggestions";

const server = vi.hoisted(() => ({
  request: vi.fn(),
  api: {
    token: "dev:testing",
    baseUrl: "local",
    getSettings: async () => ({}),
  },
}));
vi.mock("../lib/instances", () => ({ api: server.api }));
vi.mock("../lib/watchReview", async (original) => ({
  ...(await original<typeof import("../lib/watchReview")>()),
  watchReviewRequest: server.request,
}));
vi.mock("../lib/audioSource", () => ({
  resolveSidecar: async () => ({
    lines: ["旅行 学校", "旅行", "電話", "食事", "時間"].map((text, index) => ({
      text,
      index,
      sourceStartMs: index * 1000,
      startMs: index * 1000,
      endMs: index * 1000 + 900,
    })),
  }),
}));
vi.mock("../lib/localEvidence", () => ({
  evidenceReader: () => () => undefined,
}));
vi.mock("../lib/calibration", async (original) => ({
  ...(await original<typeof import("../lib/calibration")>()),
  readCalibration: () => undefined,
}));
vi.mock("../lib/placement", async (original) => ({
  ...(await original<typeof import("../lib/placement")>()),
  readPlacement: () => undefined,
}));
vi.mock("../lib/episodeSuggestions", async (original) => ({
  ...(await original<typeof import("../lib/episodeSuggestions")>()),
  loadStudyTerms: async () => [],
}));
vi.mock("../lib/vocabularySetup", () => ({
  studyVocabulary: async () => ({ buckets: { 時間: "known" } }),
}));

afterEach(cleanup);
it(
  "resumes an unfinished admission after reopening, " +
    "then advances through the episode exactly once",
  async () => {
    const rows: WatchReviewItem[] = [];
    const attempts: string[] = [];
    server.request.mockImplementation(async (path, method, body) => {
      if (method === "GET") return { items: rows.slice() };
      if (method === "POST") {
        const row = { ...body, id: "row" + rows.length, state: "bookmark" };
        rows.push(row);
        return row;
      }
      expect(method).toBe("PUT");
      expect(body.rating).toBe("admit");
      attempts.push(body.actionId);
      if (attempts.length === 1) throw Error("offline");
      const i = rows.findIndex((row) => "/" + row.id === path);
      rows[i] = { ...rows[i], state: "scheduled", admittedAtMs: Date.now() };
      return rows[i];
    });
    const open = () => {
      const view = render(
        <EpisodeSuggestions
          episode={
            {
              id: "show/1",
              title: "Sample",
              lang: "ja",
              source: "daemon",
            } as LibraryEpisode
          }
          initialCount={1}
          onSaved={() => {}}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Generate cards" }));
      return view;
    };
    const failed = open();
    await screen.findByRole(
      "button",
      { name: "Retry remaining cards" },
      { timeout: 8000 },
    );
    failed.unmount();
    for (let i = 0; i < 4; i++) {
      const batch = open();
      await screen.findByText("1 card added.");
      batch.unmount();
    }
    open();
    expect(
      (
        await screen.findByRole("button", { name: "No new cards" })
      ).hasAttribute("disabled"),
    ).toBe(true);
    expect(attempts[0]).toBe(attempts[1]);
    expect(attempts).toHaveLength(5);
    expect(rows.map((r) => r.lineStartMs)).toEqual([0, 0, 2000, 3000]);
    expect(new Set(rows.map((r) => r.focus))).toEqual(
      new Set(["旅行", "学校", "電話", "食事"]),
    );
  },
  20000,
);
