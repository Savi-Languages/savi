import { describe, expect, it } from "vitest";
import { buildSourceNames, EMPTY_SOURCE_NAMES, sourceLabel } from "./sourceLabel";
import type { EpisodeSummary } from "./types";

const episodes = [
  {
    id: "GO Vive a tu manera/S01E11",
    title: "GO! Vive a tu manera S01E11",
    lang: "es",
    lineCount: 300,
    durationMs: 1_400_000,
    takeCount: 1,
    show: "GO! Vive a tu manera",
    showId: "netflix:80209013",
  },
] as unknown as EpisodeSummary[];

describe("sourceLabel", () => {
  it("names a watched show from the library", () => {
    const names = buildSourceNames(episodes);
    expect(sourceLabel("watch:netflix:80209013", names)).toBe("GO! Vive a tu manera");
  });

  it("falls back to a readable platform when the show is unknown", () => {
    // Web has no daemon to ask, and an id can outlive its episodes.
    expect(sourceLabel("watch:netflix:80220491")).toBe("Netflix · 80220491");
    expect(sourceLabel("watch:netflix:80220491", EMPTY_SOURCE_NAMES)).toBe("Netflix · 80220491");
  });

  it("calls out a host-only id instead of printing the platform twice", () => {
    // "netflix.com:netflix" means episode-id derivation ran on a page it
    // couldn't identify — the founder saw exactly this string.
    expect(sourceLabel("watch:netflix.com:netflix")).toBe("Netflix (unidentified)");
  });

  it("replaces a flashcard session UUID with a name", () => {
    expect(sourceLabel("flashcard:023e3f85-866e-4147-8f81-74f57e11ec95")).toBe("Flashcard session");
  });

  it("humanizes a reverse-DNS bundle id", () => {
    expect(sourceLabel("ambient:com.rosettastone.Learn")).toBe("Rosettastone Learn");
    expect(sourceLabel("ambient:Spotify")).toBe("Spotify");
    expect(sourceLabel("ambient:com.spotify.client")).toBe("Spotify Client");
    // An iPad app on Apple silicon: the `maccatalyst.` wrapper is plumbing,
    // and leaving it in made the label read "Com Rosettastone …".
    expect(sourceLabel("ambient:maccatalyst.com.rosettastone.totale.companionhd")).toBe(
      "Rosettastone Totale Companionhd",
    );
  });

  it("names a re-listened episode from the library", () => {
    const names = buildSourceNames(episodes);
    expect(sourceLabel("relisten:GO Vive a tu manera/S01E11", names)).toBe(
      "GO! Vive a tu manera S01E11",
    );
  });

  it("never returns a raw key it cannot parse", () => {
    expect(sourceLabel("relisten:Unknown/Ep")).toBe("Unknown/Ep");
    expect(sourceLabel("weird:thing")).toBe("thing");
    expect(sourceLabel("nocolon")).toBe("nocolon");
    expect(sourceLabel("ambient:")).toBe("Ambient audio");
  });
});
