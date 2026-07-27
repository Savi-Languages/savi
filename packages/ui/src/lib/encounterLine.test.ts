import { describe, expect, it, vi } from "vitest";
import { parseLineRef, resolveEncounterLine, SidecarCache, splitAroundSurface } from "./encounterLine";
import type { LibraryEpisode } from "./driveLibrary";
import type { Sidecar } from "./types";

vi.mock("./audioSource", () => ({
  resolveSidecar: vi.fn(),
}));
import { resolveSidecar } from "./audioSource";

const episode = (id: string): LibraryEpisode =>
  ({ id, title: id, lang: "es", lineCount: 3, durationMs: 1000, takeCount: 1, source: "daemon" }) as LibraryEpisode;

const sidecar = (lines: Array<{ index: number; text: string }>): Sidecar =>
  ({ title: "t", source: "s", lang: "es", spans: [], lines: lines.map((l) => ({ ...l, startMs: 0, endMs: 1, sourceStartMs: 0 })) }) as Sidecar;

describe("parseLineRef", () => {
  it("keeps episode ids that contain colons and slashes", () => {
    // Both real shapes: a library path id, and a platform id. Splitting on ":"
    // would truncate either one.
    expect(parseLineRef("episode:Mi Show/S01E03:line:412")).toEqual({
      episodeId: "Mi Show/S01E03",
      lineIndex: 412,
    });
    expect(parseLineRef("episode:netflix:80220493:line:7")).toEqual({
      episodeId: "netflix:80220493",
      lineIndex: 7,
    });
  });

  it("returns null for sources that address no line", () => {
    for (const s of ["ambient:Spotify", "episode:Show/Ep", "", undefined, null, "episode:x:line:abc", "episode::line:1"]) {
      expect(parseLineRef(s)).toBeNull();
    }
  });
});

describe("resolveEncounterLine", () => {
  it("matches the ORIGINAL line index, not the array position", async () => {
    // A condensed episode's sidecar holds only surviving lines. Position 0 is
    // line 5 here — indexing the array would show the wrong sentence.
    vi.mocked(resolveSidecar).mockResolvedValue(
      sidecar([
        { index: 5, text: "No es mía." },
        { index: 12, text: "Es de mi hermana." },
      ]),
    );
    const cache = new SidecarCache([episode("Show/Ep")]);
    expect(await resolveEncounterLine("episode:Show/Ep:line:12", cache)).toBe("Es de mi hermana.");
    expect(await resolveEncounterLine("episode:Show/Ep:line:5", cache)).toBe("No es mía.");
    expect(await resolveEncounterLine("episode:Show/Ep:line:99", cache)).toBeNull();
  });

  it("fetches each episode's sidecar once, including failures", async () => {
    vi.mocked(resolveSidecar).mockReset();
    vi.mocked(resolveSidecar).mockRejectedValue(new Error("deleted"));
    const cache = new SidecarCache([episode("Show/Ep")]);
    // A deleted episode must not be refetched once per card in the session.
    const lines = await Promise.all([
      resolveEncounterLine("episode:Show/Ep:line:1", cache),
      resolveEncounterLine("episode:Show/Ep:line:2", cache),
      resolveEncounterLine("episode:Show/Ep:line:3", cache),
    ]);
    expect(lines).toEqual([null, null, null]);
    expect(resolveSidecar).toHaveBeenCalledTimes(1);
  });

  it("resolves to null for an episode the host does not have", async () => {
    vi.mocked(resolveSidecar).mockReset();
    // The web case: an episode never synced to Drive is simply absent, and
    // must not be fetched at all.
    const cache = new SidecarCache([]);
    expect(await resolveEncounterLine("episode:Gone/Ep:line:1", cache)).toBeNull();
    expect(resolveSidecar).not.toHaveBeenCalled();
  });
});

describe("splitAroundSurface", () => {
  it("splits around the form, ignoring case but not accents", () => {
    expect(splitAroundSurface("Mía es la culpa.", "mía")).toEqual(["", "Mía", " es la culpa."]);
    // `mas` and `más` are different Spanish words; folding accents would
    // highlight the wrong token.
    expect(splitAroundSurface("No mas que eso.", "más")).toBeNull();
  });

  it("returns null when the form is not in the line", () => {
    // Subtitles get re-punctuated and re-cased; a wrong highlight is worse
    // than no highlight.
    expect(splitAroundSurface("Es de mi hermana.", "amigas")).toBeNull();
    expect(splitAroundSurface("cualquier cosa", "")).toBeNull();
  });
});
