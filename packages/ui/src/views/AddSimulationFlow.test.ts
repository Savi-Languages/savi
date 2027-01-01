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
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import type {
  MediaMovieDetail,
  ShowSearchResponse,
  ShowSeasonResponse,
} from "../lib/types";
import AddSimulationFlow from "./AddSimulationFlow";
import * as library from "../lib/useReadingSummaries";
import { emptyReadingProgress, type ReadingSummary } from "../lib/reading";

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
  vi.spyOn(api, "getReviewOverview").mockRejectedValue(
    new Error("not needed in this test"),
  );
  vi.spyOn(api, "engagementStats").mockRejectedValue(
    new Error("not needed in this test"),
  );
  vi.spyOn(api, "listApiKeys").mockRejectedValue(
    new Error("not needed in this test"),
  );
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
    // Scoped to a role rather than a hardcoded placeholder string — the
    // placeholder text itself is media-aware and under test below, so the
    // driver can't assume its value the way it could when it was constant.
    async search(query: string) {
      fireEvent.change(screen.getByRole("textbox"), {
        target: { value: query },
      });
      fireEvent.click(screen.getByRole("button", { name: "Search" }));
      await waitFor(() =>
        expect(api.mediaSearch).toHaveBeenCalledWith(query, mediaType),
      );
    },
    async pick(hit: { tmdbId: number; title: string }) {
      const button = await screen.findByText(hit.title);
      fireEvent.click(button);
      await waitFor(() =>
        expect(root().getAttribute("data-phase")).toBe("setup"),
      );
      // Wait past the detail fetch too — otherwise an absent testid could
      // just mean "hasn't loaded yet" rather than "movies never render one".
      await waitFor(() =>
        expect(within(root()).queryByText(/Loading/)).toBeNull(),
      );
    },
    async startRun() {
      fireEvent.click(
        screen.getByRole("button", { name: "Prepare subtitles" }),
      );
      await waitFor(() =>
        expect(root().getAttribute("data-phase")).toBe("running"),
      );
    },
    phase(): string | null {
      return root().getAttribute("data-phase");
    },
    header(): string {
      return (
        within(root()).getByRole("heading", { level: 2 }).textContent ?? ""
      );
    },
    placeholder(): string | null {
      return screen.getByRole("textbox").getAttribute("placeholder");
    },
    queryByText(text: string | RegExp) {
      return within(root()).queryByText(text);
    },
    queryByTestId(id: string) {
      return within(root()).queryByTestId(id);
    },
    getByTestId(id: string) {
      return within(root()).getByTestId(id);
    },
  };
}

it("forgets the picked film before switching to shows", async () => {
  const film = { tmdbId: 7, title: "The lake", year: 2026, posterUrl: null };
  vi.spyOn(api, "mediaSearch").mockResolvedValue({ results: [film] });
  vi.spyOn(api, "movieDetail").mockResolvedValue({
    ...film,
    rating: null,
    genres: [],
    runtimeMinutes: 90,
  });
  const season = vi.spyOn(api, "mediaSeason").mockRejectedValue(Error("none"));
  const flow = renderFlow({ mediaType: "movie" });
  await flow.search("lake");
  await flow.pick(film);
  expect(api.movieDetail).toHaveBeenCalledWith(7);
  fireEvent.click(await screen.findByRole("button", { name: "Back" }));
  fireEvent.click(screen.getByRole("button", { name: "Shows" }));
  expect(flow.placeholder()).toBe("Search shows");
  expect(season).not.toHaveBeenCalled();
});

describe("AddSimulationFlow — SV-48 movie path", () => {
  it("keeps late matches out of a newer search", async () => {
    const hit = { tmdbId: 1, title: "New series", year: 2026, posterUrl: null };
    let resolve!: (response: ShowSearchResponse) => void;
    vi.spyOn(api, "mediaSearch")
      .mockImplementationOnce(() => new Promise((ok) => (resolve = ok)))
      .mockResolvedValue({ results: [hit] });
    const flow = renderFlow({ mediaType: "tv" });
    await flow.search("old");
    await flow.search("new");
    await screen.findByText("New series");
    await act(async () => {
      resolve({ results: [{ ...hit, title: "Old series" }] });
    });
    expect(screen.queryByText("Old series")).toBeNull();
    expect(screen.getByText("New series")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "" } });
    expect(screen.queryByText("New series")).toBeNull();
  });
  it(
    "a film goes straight from search to setup, " + "with no season step",
    async () => {
      const searchResponse: ShowSearchResponse = {
        results: [
          {
            tmdbId: 1417,
            title: "Pan's Labyrinth",
            year: 2006,
            posterUrl: null,
          },
        ],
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
      vi.spyOn(api, "movieDetail")
        .mockRejectedValueOnce(new Error("Connection interrupted"))
        .mockResolvedValue(movieDetail);

      const flow = renderFlow({ mediaType: "movie" });
      // The search screen itself must read as a film picker, not a show
      // picker — this is the copy the render test originally missed, since
      // it only asserted on the season-picker testid past this point.
      expect(flow.header()).toBe("Find a title");
      expect(flow.placeholder()).toBe("Search movies");
      expect(
        screen.getByRole("button", { name: "Movies", pressed: true }),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Shows" }));
      expect(flow.placeholder()).toBe("Search shows");
      fireEvent.click(screen.getByRole("button", { name: "Movies" }));

      await flow.search("pan's labyrinth");
      await flow.pick({ tmdbId: 1417, title: "Pan's Labyrinth" });
      fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
      const minutes = await screen.findByRole<HTMLInputElement>("spinbutton", {
        name: "Watch minutes/day",
      });
      fireEvent.change(minutes, { target: { value: "" } });
      expect(minutes.value).toBe("");
      fireEvent.click(
        screen.getByRole("button", {
          name: "Prepare subtitles",
        }),
      );
      expect(flow.phase()).toBe("setup");
      fireEvent.change(minutes, { target: { value: "15" } });
      expect(minutes.value).toBe("15");

      expect(flow.phase()).toBe("setup");
      expect(flow.queryByTestId("season-picker")).toBeNull();
      expect(flow.queryByTestId("episode-list")).toBeNull();
      expect(api.movieDetail).toHaveBeenCalledWith(1417);
      // SV-48: the setup screen is where the decision to simulate gets made —
      // a film's runtime (the design doc's own "one film at 118 minutes"
      // comparison) must be visible there, not just on the finished watchlist
      // row. `metaParts` used to push the episode count only for TV, leaving a
      // film's setup screen with rating and genres but no length at all.
      expect(flow.queryByText(/118 min/)).toBeTruthy();

      // Never resolves — pins the running step's copy at "fetching", where the
      // show-only "N/M episodes" and per-item "E1" chip used to leak through.
      vi.spyOn(api, "fetchMediaSubtitles").mockReturnValue(
        new Promise(() => {}),
      );
      await flow.startRun();
      expect(flow.queryByText("Fetching the film's subtitles")).toBeTruthy();
      expect(flow.queryByText(/\d+\/\d+ episodes?/)).toBeNull();
      expect(flow.queryByText("E1")).toBeNull();
    },
  );

  it("a series still stops at the season picker", async () => {
    const searchResponse: ShowSearchResponse = {
      results: [
        {
          tmdbId: 90953,
          title: "Go! Live Your Way",
          year: 2023,
          posterUrl: null,
        },
      ],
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
    // Symmetry check for the copy fixed above — TV must keep its own
    // wording exactly as it was, not just "not say film".
    expect(flow.header()).toBe("Find a title");
    expect(flow.placeholder()).toBe("Search shows");

    await flow.search("go! live your way");
    await flow.pick({ tmdbId: 90953, title: "Go! Live Your Way" });

    expect(flow.getByTestId("season-picker")).toBeTruthy();
    expect(api.mediaSeason).toHaveBeenCalledWith(90953, 1);
    const watch = screen.getByRole("slider", { name: "Watching per day" });
    fireEvent.change(watch, { target: { value: "35" } });
    expect(
      screen.getByRole<HTMLInputElement>("spinbutton", {
        name: "Watch minutes/day",
      }).value,
    ).toBe("35");
    const count = screen.getByRole("spinbutton", { name: "Reviews/day" });
    fireEvent.change(count, { target: { value: "125" } });
    expect(
      screen.getByRole<HTMLInputElement>("slider", {
        name: "Reviews per day",
      }).value,
    ).toBe("125");

    // Keep the singular count and visible episode name during preparation.
    vi.spyOn(api, "fetchMediaSubtitles").mockReturnValue(new Promise(() => {}));
    await flow.startRun();
    expect(flow.queryByText("Fetching subtitles — 0/1 episode")).toBeTruthy();
    expect(flow.queryByText("Episode 1")).toBeTruthy();
  });
});

it("searches only when a suggested library show is selected", async () => {
  function episode(id: string, lang: string, show: string): ReadingSummary {
    return {
      id,
      lang,
      title: id,
      author: show,
      sentenceCount: 1,
      version: 1,
      durationMs: null,
      updatedAtMs: 0,
      progress: emptyReadingProgress(),
      source: {
        kind: "episode",
        episodeId: id,
        episodeKey: id,
        showKey: show,
        showTitle: show,
        captureId: null,
        transcriptHash: "",
        sidecarHash: "",
        audioMd5: null,
        adapterVersion: 1,
        transcriptScope: "raw-track",
        audioCoverage: "none",
      },
    };
  }
  const hidden = episode("4", "ja", "Archived");
  hidden.progress.archived = true;
  vi.spyOn(library, "useReadingSummaries").mockReturnValue({
    books: [
      episode("1", "ja", "海辺の手紙"),
      episode("2", "ja", "海辺の手紙"),
      episode("3", "en", "Other language"),
      hidden,
    ],
    error: false,
  });
  const search = vi
    .spyOn(api, "mediaSearch")
    .mockResolvedValue({ results: [] });
  renderFlow({ mediaType: "tv" });
  expect(screen.queryByText("Archived")).toBeNull();
  expect(screen.queryByText("Other language")).toBeNull();
  const show = screen.getByRole("button", { name: /海辺の手紙/ });
  expect(search).not.toHaveBeenCalled();
  fireEvent.click(show);
  await screen.findByText("Nothing matched.");
  expect(search).toHaveBeenCalledWith("海辺の手紙", "tv");
});
