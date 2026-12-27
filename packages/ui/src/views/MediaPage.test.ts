// @vitest-environment jsdom
//
// SV-48: `SimulationExplainer` was entirely TV-worded ("season", "show",
// "episode by episode") and rendered unchanged on the Movies tab, from a
// button shared with Shows. Nothing asserted on its text, which is how that
// survived. This pins the movie wording and, symmetrically, that the TV
// wording didn't drift while media-type-branching the copy.
//
// Reads the whole rendered container's textContent rather than `getByText`:
// the explainer's sentences interleave plain text with inline <span>s, so a
// regex against a substring matches both the wrapping <p> and its ancestor
// <section> and getByText throws on the ambiguity. Whole-container text
// avoids the node-matching question entirely.

import { createElement } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import type { MediaTab } from "../lib/navigation";
import MediaPage, { SimulationExplainer } from "./MediaPage";
import type { ShowSimulationSummary } from "../lib/types";

// MediaPage pulls the watch library through the daemon; the add-simulation
// tests below care only about the panel, so the hook is stubbed out whole.
vi.mock("../lib/showLibrary", () => ({
  useShowLibrary: () => ({
    shows: [],
    episodes: [],
    loading: false,
    unwired: true,
    error: null,
  }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("can clear an active filter even when every film matches", async () => {
  const film: ShowSimulationSummary = {
    id: "one",
    tmdbId: 1,
    mediaType: "movie",
    title: "Rain",
    lang: "ja",
    rating: 8,
    genres: ["Drama"],
    knownRatio: 0.65,
    gainPerHour: 4,
    seasonNumber: null,
    posterUrl: null,
    episodeCount: 1,
    totalRuntimeMinutes: 90,
    gainedCount: 6,
    seededCount: 12,
    wordsPerMinute: 60,
    speakingMs: 1000,
    tokenCount: 100,
    reviewsPerDay: 10,
    viewMinutesPerDay: 30,
    watchGlossed: false,
    simDays: 3,
    createdAtMs: 0,
  };
  vi.spyOn(api, "listSimulations").mockResolvedValue({ simulations: [film] });
  vi.spyOn(api, "engagementStats").mockRejectedValue(Error("offline"));
  render(createElement(MediaPage, { tab: "movies" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Sort and filter" }),
  );
  const known = await screen.findByLabelText("Minimum known (%)");
  fireEvent.click(screen.getByRole("button", { name: "Sort lowest first" }));
  fireEvent.change(known, { target: { value: "30" } });
  fireEvent.click(screen.getByRole("button", { name: "Show results" }));
  expect(screen.getByText(/Gain per hour ↑/)).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("1 of 1 shown");
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Sort and filter" }));
  const reset = await screen.findByLabelText("Minimum known (%)");
  expect((reset as HTMLInputElement).value).toBe("");
});

describe("SimulationExplainer", () => {
  it("uses film wording on the Movies tab, with no leftover TV nouns", () => {
    const { container } = render(
      createElement(SimulationExplainer, { mediaType: "movie" }),
    );
    const content = container.textContent ?? "";
    expect(content).toMatch(/what would this film actually teach me/);
    expect(content).toMatch(/scene by scene/);
    expect(content).toMatch(/words the film taught you/);
    expect(content).toMatch(/a film talks faster/);
    expect(content).toMatch(/new words the film would put/);
    expect(content).toMatch(/a film needs an API key/);
    // None of the TV-specific nouns should leak through.
    expect(content).not.toMatch(/season/i);
    expect(content).not.toMatch(/\bshow\b/i);
    expect(content).not.toMatch(/episode by episode/);
    expect(content).not.toMatch(/\bepisodes\b/i);
  });

  it("keeps the original TV wording on the Shows tab", () => {
    const { container } = render(
      createElement(SimulationExplainer, { mediaType: "tv" }),
    );
    const content = container.textContent ?? "";
    expect(content).toMatch(/what would this season actually teach me/);
    expect(content).toMatch(/fetches the season's real subtitles/);
    expect(content).toMatch(/episode by episode/);
    expect(content).toMatch(/words the show taught you/);
    expect(content).toMatch(/a season talks faster/);
    expect(content).toMatch(/new words the show would put/);
    expect(content).toMatch(/a season needs an API key/);
    expect(content).toMatch(/episodes it does not carry/);
    expect(content).not.toMatch(/\bfilm\b/i);
  });
});

// SV-48 review: the add-simulation panel used to survive a Shows↔Movies tab
// switch. `flow` is MediaPage state and nothing reset it on `tab` change, so
// the panel stayed open while `mediaType` flipped underneath it — the film
// you had picked relabelled itself as a season, refetched the movie's tmdbId
// as `GET /v2/media/tv/<id>/season/1`, and a run completing after the switch
// would have persisted a film as a TV row (or a one-episode season as a
// movie). The panel belongs to the tab it was opened on, so switching tabs
// closes it — the prefill of a re-run belongs to that tab too.
describe("MediaPage — the add-simulation flow is scoped to its tab", () => {
  function renderPage(tab: MediaTab) {
    vi.spyOn(api, "listSimulations").mockResolvedValue({ simulations: [] });
    return render(createElement(MediaPage, { tab }));
  }

  it("closes the panel when the tab changes", async () => {
    const { rerender } = renderPage("movies");
    fireEvent.click(
      await screen.findByRole("button", { name: "New forecast" }),
    );
    expect(screen.getByTestId("add-simulation-flow")).toBeTruthy();

    rerender(createElement(MediaPage, { tab: "shows" }));

    expect(screen.queryByTestId("add-simulation-flow")).toBeNull();
  });

  it("never refetches a picked film's tmdbId as a TV season", async () => {
    vi.spyOn(api, "mediaSearch").mockResolvedValue({
      results: [
        { tmdbId: 1417, title: "Pan's Labyrinth", year: 2006, posterUrl: null },
      ],
    });
    vi.spyOn(api, "movieDetail").mockResolvedValue({
      tmdbId: 1417,
      title: "Pan's Labyrinth",
      year: 2006,
      posterUrl: null,
      rating: 8.2,
      genres: ["Fantasy", "Drama"],
      runtimeMinutes: 118,
    });
    // Rejecting rather than calling through: a regression here must fail on
    // the assertion below, not by reaching for a real server.
    const mediaSeason = vi
      .spyOn(api, "mediaSeason")
      .mockRejectedValue(new Error("a film must never be fetched as a season"));

    const { rerender } = renderPage("movies");
    fireEvent.click(
      await screen.findByRole("button", { name: "New forecast" }),
    );
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "pan's labyrinth" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByText("Pan's Labyrinth"));
    await waitFor(() =>
      expect(
        screen.getByTestId("add-simulation-flow").getAttribute("data-phase"),
      ).toBe("setup"),
    );

    rerender(createElement(MediaPage, { tab: "shows" }));

    // The flow's detail effect keys on `mediaType`; left mounted, the flip
    // fired a season fetch for a movie id against a different title.
    await waitFor(() =>
      expect(screen.queryByTestId("add-simulation-flow")).toBeNull(),
    );
    expect(mediaSeason).not.toHaveBeenCalled();
  });
});
