// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import EngagementStats from "./EngagementStats";
import type { EpisodeSummary } from "../lib/types";
const mocks = vi.hoisted(() => ({
  episodes: [] as EpisodeSummary[],
  engagement: vi.fn(),
  daemon: vi.fn(),
}));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/showLibrary", () => ({
  useShowLibrary: () => ({
    episodes: mocks.episodes,
    loading: false,
    unwired: true,
    error: null,
  }),
}));
vi.mock("../lib/instances", () => ({
  api: { engagementStats: mocks.engagement },
  daemonApi: { hasBaseUrl: false, getEpisodes: mocks.daemon },
}));
vi.mock("recharts", () => ({
  ResponsiveContainer: () => null,
  Bar: () => null,
  BarChart: () => null,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
}));
const episode: EpisodeSummary = {
  id: "Original_Show/S01E02",
  title: "Original Show S01E02",
  show: "Original Show",
  showId: "netflix:123456",
  lang: "ja",
  durationMs: 60000,
  lineCount: 2,
  takeCount: 1,
};
beforeEach(() => {
  mocks.episodes = [];
  mocks.daemon.mockClear();
  mocks.engagement.mockResolvedValue({
    bucketMs: 900000,
    buckets: [
      {
        bucketStartMs: Math.floor(Date.now() / 900000) * 900000,
        kind: "watch",
        engagedMs: 60000,
      },
    ],
    totals: {
      watchMs: 60000,
      flashcardMs: 0,
      relistenMs: 0,
      listenMs: 0,
      ambientMs: 0,
    },
    topSources: [
      { source: "watch:netflix:123456", kind: "watch", engagedMs: 30000 },
      {
        source: "relisten:Original_Show/S01E02",
        kind: "relisten",
        engagedMs: 30000,
      },
    ],
  });
});
afterEach(cleanup);
it(
  "names cloud activity from a synced " + "library without a desktop daemon",
  async () => {
    mocks.episodes = [episode];
    render(createElement(EngagementStats));
    expect(await screen.findByText("Original Show")).toBeTruthy();
    expect(screen.getByText("Original Show S01E02")).toBeTruthy();
    expect(mocks.daemon).not.toHaveBeenCalled();
  },
);
it(
  "refreshes names when the library " + "arrives after the stats report",
  async () => {
    const { rerender } = render(createElement(EngagementStats));
    expect(await screen.findByText("Netflix · 123456")).toBeTruthy();
    mocks.episodes = [episode];
    rerender(createElement(EngagementStats));
    expect(await screen.findByText("Original Show")).toBeTruthy();
    expect(screen.queryByText("Netflix · 123456")).toBeNull();
  },
);
it("drops old labels when the current library changes", async () => {
  mocks.episodes = [episode];
  const { rerender } = render(createElement(EngagementStats));
  expect(await screen.findByText("Original Show")).toBeTruthy();
  mocks.episodes = [];
  rerender(createElement(EngagementStats));
  expect(await screen.findByText("Netflix · 123456")).toBeTruthy();
  expect(screen.queryByText("Original Show")).toBeNull();
});
