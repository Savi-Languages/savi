// @vitest-environment jsdom
//
// The render tests below need jsdom + Testing Library (see
// AddSimulationFlow.test.ts's header for why this is a per-file pragma
// rather than the suite default) to cover the SV-48 "1 episodes" regression:
// nothing asserted on the watchlist row's rendered text before, which is
// exactly how a film reading "118m · 1 episodes · Drama" shipped.

import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import type { ShowSimulationSummary } from "../lib/types";
import type { WpmThreshold } from "../lib/showSim";
import SimulationRow, { knownPctClass, seasonLabel } from "./SimulationRow";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const WPM: WpmThreshold = {
  thresholdWpm: 120,
  isDefault: true,
  basis: "default",
};

function baseSim(
  overrides: Partial<ShowSimulationSummary>,
): ShowSimulationSummary {
  return {
    id: "sim-1",
    lang: "es",
    tmdbId: 1417,
    mediaType: "movie",
    seasonNumber: null,
    title: "Pan's Labyrinth",
    posterUrl: null,
    rating: 8.2,
    genres: ["Fantasy", "Drama"],
    episodeCount: 1,
    totalRuntimeMinutes: 118,
    knownRatio: 0.8,
    gainPerHour: 12.3,
    gainedCount: 40,
    seededCount: 60,
    wordsPerMinute: 130,
    speakingMs: 4_000_000,
    tokenCount: 9_000,
    reviewsPerDay: 20,
    viewMinutesPerDay: 60,
    watchGlossed: true,
    simDays: 2,
    createdAtMs: 0,
    ...overrides,
  };
}

// SV-48: films carry seasonNumber: null (they have no season). The row used
// to render `S${sim.seasonNumber}` unconditionally, which produced a bare
// "Snull" chip for a movie simulation — this is the regression test for that.
describe("seasonLabel", () => {
  it("labels a TV season", () => {
    expect(seasonLabel(1)).toBe("S1");
    expect(seasonLabel(3)).toBe("S3");
  });

  it("labels a film (no season) rather than rendering null", () => {
    expect(seasonLabel(null)).toBe("Film");
  });
});

describe("knownPctClass", () => {
  it("flags below-threshold comprehension red", () => {
    expect(knownPctClass(0.5)).toBe("text-danger");
  });

  it("leaves comfortable comprehension unstyled", () => {
    expect(knownPctClass(0.9)).toBe("text-text");
  });
});

describe("the simulation watchlist", () => {
  const props = { wpm: WPM, onDeleted: () => {}, onRerun: () => {} };

  it("uses a title tile if a poster fails, and accepts a new URL", () => {
    const sim = baseSim({ posterUrl: "/missing.jpg" });
    const { container, rerender } = render(
      createElement(SimulationRow, { ...props, sim }),
    );
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("PL")).toBeTruthy();
    rerender(
      createElement(SimulationRow, {
        ...props,
        sim: { ...sim, posterUrl: "/replacement.jpg" },
      }),
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "/replacement.jpg",
    );
  });

  it("requests season targets only for TV, including specials", () => {
    const get = vi.spyOn(api, "getJson").mockResolvedValue({
      episodes: [],
      topWords: [],
      source: "rules",
    });
    const sim = baseSim({});
    const view = render(createElement(SimulationRow, { ...props, sim }));
    expect(get).not.toHaveBeenCalled();
    view.rerender(
      createElement(SimulationRow, {
        ...props,
        sim: { ...sim, mediaType: "tv", seasonNumber: 0 },
      }),
    );
    expect(get).toHaveBeenCalledWith("/v2/shows/1417/season/0/targets?lang=es");
  });

  it("retries details in place and clears the failed read", async () => {
    const sim = baseSim({});
    const detail = {
      ...sim,
      distributionAvailable: false,
      gainBands: [],
      gainOffList: 0,
      gainSupersenses: [],
    };
    const read = vi
      .spyOn(api, "getSimulation")
      .mockRejectedValueOnce(Error("Temporarily unavailable"))
      .mockResolvedValueOnce(detail);
    const view = render(createElement(SimulationRow, { ...props, sim }));
    fireEvent.click(screen.getByRole("button", { name: /Pan's Labyrinth/ }));
    const retry = await screen.findByRole("button", { name: "Retry details" });
    expect(screen.getByRole("alert").textContent).toContain("details");
    fireEvent.click(retry);
    await screen.findByText("Expected gain");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry details" })).toBeNull();
    const updated = { ...detail, createdAtMs: 12345, gainedCount: 75 };
    read.mockResolvedValueOnce(updated);
    view.rerender(createElement(SimulationRow, { ...props, sim: updated }));
    await screen.findByText(/75 words learned/);
    expect(screen.queryByText(/40 words learned/)).toBeNull();
  });
});

// SV-48: a film's row unconditionally rendered `{episodeCount} episodes`,
// reading "1 episodes" for every movie. A film's episode count is a modeling
// artifact (always 1), not something to show the user — the segment must be
// omitted entirely, not just pluralized. TV keeps the segment and now
// pluralizes correctly for a one-episode season too.
describe("SimulationRow — episode-count segment", () => {
  it("omits the episode-count segment entirely for a film", () => {
    render(
      createElement(SimulationRow, {
        sim: baseSim({}),
        wpm: WPM,
        onDeleted: () => {},
        onRerun: () => {},
      }),
    );
    expect(screen.queryByText(/episode/)).toBeNull();
    // The runtime is still shown — it's the film's length that matters here.
    expect(screen.getByText("1h 58m")).toBeTruthy();
  });

  it("pluralizes a multi-episode TV season", () => {
    render(
      createElement(SimulationRow, {
        sim: baseSim({
          mediaType: "tv",
          seasonNumber: 1,
          episodeCount: 13,
          totalRuntimeMinutes: 403,
        }),
        wpm: WPM,
        onDeleted: () => {},
        onRerun: () => {},
      }),
    );
    expect(screen.getByText("13 episodes")).toBeTruthy();
  });

  it("uses the singular for a one-episode TV season", () => {
    render(
      createElement(SimulationRow, {
        sim: baseSim({
          mediaType: "tv",
          seasonNumber: 1,
          episodeCount: 1,
          totalRuntimeMinutes: 31,
        }),
        wpm: WPM,
        onDeleted: () => {},
        onRerun: () => {},
      }),
    );
    expect(screen.getByText("1 episode")).toBeTruthy();
    expect(screen.queryByText("1 episodes")).toBeNull();
  });
});
