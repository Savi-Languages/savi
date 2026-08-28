// @vitest-environment jsdom
//
// SV-48: the movie path through AddSimulationFlow. A film has no season, so
// picking one must skip straight from search to setup with neither the
// season picker nor an episode list rendered — a series must still stop at
// the season picker. This is the first component-render test in @savi/ui;
// every other view test exercises exported pure functions instead (see
// SimulationRow.test.ts). Rendering here needs jsdom + Testing Library
// (added as devDependencies for this file only, via the environment pragma
// above — the suite's default `environment: "node"` in vite.config.ts is
// untouched) because the flow's phase transitions and API branching live
// inside the component itself, not in a extractable pure reducer.
//
// Kept as `.ts` (not `.tsx`, which vite.config.ts's `include` glob does not
// match) by building elements with `createElement` instead of JSX.

import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import type { MediaMovieDetail, ShowSearchResponse, ShowSeasonResponse } from "../lib/types";
import AddSimulationFlow from "./AddSimulationFlow";

// RTL's automatic afterEach(cleanup) only self-registers when it detects
// Vitest's globals mode; this suite runs with `test.globals` unset (the
// project default), so cleanup must be called by hand or the previous
// test's tree is still in the document, which is what caused the "found
// multiple elements" failure this comment is replacing.
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** These three are best-effort prefills in the real flow (rate estimates,
 *  key presence) — every call site swallows their errors, so rejecting them
 *  keeps each test scoped to the search→pick behavior under test. */
function stubBestEffortCalls() {
  vi.spyOn(api, "getReviewOverview").mockRejectedValue(new Error("not needed in this test"));
  vi.spyOn(api, "engagementStats").mockRejectedValue(new Error("not needed in this test"));
  vi.spyOn(api, "listApiKeys").mockRejectedValue(new Error("not needed in this test"));
}

function renderFlow({ mediaType }: { mediaType: "tv" | "movie" }) {
  stubBestEffortCalls();
  render(
    createElement(AddSimulationFlow, {
      mediaType,
      prefill: null,
      onClose: () => {},
      onDone: () => {},
    }),
  );
  const root = () => screen.getByTestId("add-simulation-flow");
  return {
    async search(query: string) {
      fireEvent.change(screen.getByPlaceholderText("Show name…"), {
        target: { value: query },
      });
      fireEvent.click(screen.getByRole("button", { name: "Search" }));
      await waitFor(() => expect(api.mediaSearch).toHaveBeenCalledWith(query, mediaType));
    },
    async pick(hit: { tmdbId: number; title: string }) {
      const button = await screen.findByText(hit.title);
      fireEvent.click(button);
      await waitFor(() => expect(root().getAttribute("data-phase")).toBe("setup"));
      // Wait past the detail fetch too — otherwise an absent testid could
      // just mean "hasn't loaded yet" rather than "movies never render one".
      await waitFor(() => expect(within(root()).queryByText(/Loading/)).toBeNull());
    },
    phase(): string | null {
      return root().getAttribute("data-phase");
    },
    queryByTestId(id: string) {
      return within(root()).queryByTestId(id);
    },
    getByTestId(id: string) {
      return within(root()).getByTestId(id);
    },
  };
}

describe("AddSimulationFlow — SV-48 movie path", () => {
  it("a film goes straight from search to setup, with no season step", async () => {
    const searchResponse: ShowSearchResponse = {
      results: [{ tmdbId: 1417, title: "Pan's Labyrinth", year: 2006, posterUrl: null }],
    };
    vi.spyOn(api, "mediaSearch").mockResolvedValue(searchResponse);
    const movieDetail: MediaMovieDetail = {
      tmdbId: 1417,
      title: "Pan's Labyrinth",
      year: 2006,
      posterUrl: null,
      rating: 8.2,
      genres: ["Fantasy", "Drama"],
      runtimeMinutes: 118,
    };
    vi.spyOn(api, "movieDetail").mockResolvedValue(movieDetail);

    const flow = renderFlow({ mediaType: "movie" });
    await flow.search("pan's labyrinth");
    await flow.pick({ tmdbId: 1417, title: "Pan's Labyrinth" });

    expect(flow.phase()).toBe("setup");
    expect(flow.queryByTestId("season-picker")).toBeNull();
    expect(flow.queryByTestId("episode-list")).toBeNull();
    expect(api.movieDetail).toHaveBeenCalledWith(1417);
  });

  it("a series still stops at the season picker", async () => {
    const searchResponse: ShowSearchResponse = {
      results: [{ tmdbId: 90953, title: "Go! Live Your Way", year: 2023, posterUrl: null }],
    };
    vi.spyOn(api, "mediaSearch").mockResolvedValue(searchResponse);
    const season: ShowSeasonResponse = {
      show: {
        tmdbId: 90953,
        title: "Go! Live Your Way",
        year: 2023,
        posterUrl: null,
        rating: 7.1,
        genres: ["Animation"],
        seasonCount: 1,
      },
      season: {
        seasonNumber: 1,
        episodes: [{ episodeNumber: 1, name: "Episode 1", runtimeMinutes: 24 }],
      },
    };
    vi.spyOn(api, "mediaSeason").mockResolvedValue(season);

    const flow = renderFlow({ mediaType: "tv" });
    await flow.search("go! live your way");
    await flow.pick({ tmdbId: 90953, title: "Go! Live Your Way" });

    expect(flow.getByTestId("season-picker")).toBeTruthy();
    expect(api.mediaSeason).toHaveBeenCalledWith(90953, 1);
  });
});
