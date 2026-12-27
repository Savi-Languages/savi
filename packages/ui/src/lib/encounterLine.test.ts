import { describe, expect, it, vi } from "vitest";
import {
  captureIdOf,
  parseLineRef,
  resolveEncounterLine,
  SidecarCache,
  splitAroundSurface,
} from "./encounterLine";
import type { LibraryEpisode } from "./driveLibrary";
import type { Sidecar } from "./types";

vi.mock("./audioSource", () => ({
  resolveSidecar: vi.fn(),
}));
import { resolveSidecar } from "./audioSource";
import { recordingSources } from "./recordingSources";
vi.mock("./recordingSources", () => ({ recordingSources: vi.fn() }));

function cacheFor(episodes: LibraryEpisode[]) {
  vi.mocked(recordingSources).mockImplementation(async function* (id, capture) {
    for (const episode of episodes) {
      if (capture ? episode.captureId === capture : episode.id === id)
        yield episode;
    }
  });
  return new SidecarCache("es");
}

const episode = (id: string): LibraryEpisode =>
  ({
    id,
    title: id,
    lang: "es",
    lineCount: 3,
    durationMs: 1000,
    takeCount: 1,
    source: "daemon",
  }) as LibraryEpisode;

const sidecar = (
  lines: Array<{ index: number; text: string; sourceStartMs?: number }>,
): Sidecar =>
  ({
    title: "t",
    source: "s",
    lang: "es",
    spans: [],
    lines: lines.map((l) => ({ startMs: 0, endMs: 1, sourceStartMs: 0, ...l })),
  }) as Sidecar;

describe("parseLineRef", () => {
  it("keeps episode ids that contain colons and slashes", () => {
    // Both real shapes: a library path id, and a platform id. Splitting on ":"
    // would truncate either one.
    expect(parseLineRef("episode:Mi Show/S01E03:line:412")).toEqual({
      kind: "library",
      episodeId: "Mi Show/S01E03",
      lineIndex: 412,
    });
    expect(parseLineRef("episode:netflix:80220493:line:7")).toEqual({
      kind: "library",
      episodeId: "netflix:80220493",
      lineIndex: 7,
    });
  });

  it("parses the `watch:` shape the extension writes", () => {
    // The majority of a watcher's history. Handling only `episode:` left the
    // line blank on nearly every card — the founder's bug report.
    expect(parseLineRef("watch:netflix:80220493:412000")).toEqual({
      kind: "watch",
      platformId: "netflix:80220493",
      lineStartMs: 412000,
    });
  });

  it("returns null for sources that address no line", () => {
    for (const s of [
      "ambient:Spotify",
      "episode:Show/Ep",
      "",
      undefined,
      null,
      "episode:x:line:abc",
      "episode:x:line:",
      "episode:x:line: ",
      "watch:netflix: ",
      "episode::line:1",
      "watch:",
      "watch:netflix:abc",
    ]) {
      expect(parseLineRef(s)).toBeNull();
    }
  });

  it("derives capture ids exactly as the daemon does", () => {
    // Mirrors `capture::safe`. If these drift, `watch:` refs silently stop
    // matching their library episode and every line goes blank again.
    expect(captureIdOf("netflix:80220493")).toBe("netflix_80220493");
    expect(captureIdOf("youtube_abc-123.v2")).toBe("youtube_abc-123.v2");
    expect(captureIdOf("a b::c")).toBe("a_b_c");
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
    const cache = cacheFor([episode("Show/Ep")]);
    expect(
      (await resolveEncounterLine("episode:Show/Ep:line:12", cache))?.text,
    ).toBe("Es de mi hermana.");
    expect(
      (await resolveEncounterLine("episode:Show/Ep:line:5", cache))?.text,
    ).toBe("No es mía.");
    expect(
      await resolveEncounterLine("episode:Show/Ep:line:99", cache),
    ).toBeNull();
  });

  it(
    "resolves a `watch:` ref by capture " + "id and original media time",
    async () => {
      vi.mocked(resolveSidecar).mockReset();
      vi.mocked(resolveSidecar).mockResolvedValue(
        sidecar([
          { index: 0, text: "Primera línea.", sourceStartMs: 1000 },
          { index: 9, text: "No es mía.", sourceStartMs: 412000 },
        ]),
      );
      // Watching names the PLATFORM id and a media time; the library episode is
      // keyed by capture id and keeps `sourceStartMs` through the condense.
      const ep = {
        ...episode("Show/Ep"),
        captureId: "netflix_80220493",
      } as LibraryEpisode;
      const cache = cacheFor([ep]);
      const clip = await resolveEncounterLine(
        "watch:netflix:80220493:412000",
        cache,
      );
      expect(clip?.text).toBe("No es mía.");
      // The timings and episode come back too, so the caller can play the REAL
      // audio for the line instead of synthesising it.
      expect(clip?.startMs).toBe(0);
      expect(clip?.episode.id).toBe("Show/Ep");
      // A line cut by the condense simply has no text to show.
      expect(
        await resolveEncounterLine("watch:netflix:80220493:999", cache),
      ).toBeNull();
    },
  );

  it("fetches each episode's sidecar once, including failures", async () => {
    vi.mocked(resolveSidecar).mockReset();
    vi.mocked(resolveSidecar).mockRejectedValue(new Error("deleted"));
    const cache = cacheFor([episode("Show/Ep")]);
    // A deleted episode must not be refetched once per card in the session.
    const lines = await Promise.all([
      resolveEncounterLine("episode:Show/Ep:line:1", cache),
      resolveEncounterLine("episode:Show/Ep:line:2", cache),
      resolveEncounterLine("episode:Show/Ep:line:3", cache),
    ]);
    expect(lines).toEqual([null, null, null]);
    expect(resolveSidecar).toHaveBeenCalledTimes(1);
  });

  it("shares recordings across watch and library refs", async () => {
    const ep = { ...episode("Show/Ep"), captureId: "netflix_123" };
    vi.mocked(resolveSidecar)
      .mockReset()
      .mockResolvedValue(
        sidecar([{ index: 4, text: "Hola", sourceStartMs: 1000 }]),
      );
    const cache = cacheFor([ep]);
    const lines = await Promise.all([
      resolveEncounterLine("watch:netflix:123:1000", cache),
      resolveEncounterLine("episode:Show/Ep:line:4", cache),
    ]);
    expect(lines.map((l) => l?.text)).toEqual(["Hola", "Hola"]);
    expect(resolveSidecar).toHaveBeenCalledTimes(1);
  });

  it("uses a synced transcript when the computer copy fails", async () => {
    const local = episode("Show/Ep");
    const synced = { ...local, source: "drive" as const };
    const fetch = vi.mocked(resolveSidecar).mockReset();
    fetch.mockRejectedValueOnce(new Error("Missing local file"));
    fetch.mockResolvedValueOnce(sidecar([{ index: 1, text: "Buenos días" }]));
    const cache = cacheFor([local, synced]);
    const line = await resolveEncounterLine("episode:Show/Ep:line:1", cache);
    expect(line).toMatchObject({ text: "Buenos días", episode: synced });
    expect(fetch.mock.calls.map(([ep]) => ep.source)).toEqual([
      "daemon",
      "drive",
    ]);
  });

  it("resolves to null for an episode the host does not have", async () => {
    vi.mocked(resolveSidecar).mockReset();
    // The web case: an episode never synced to Drive is simply absent, and
    // must not be fetched at all.
    const cache = cacheFor([]);
    expect(
      await resolveEncounterLine("episode:Gone/Ep:line:1", cache),
    ).toBeNull();
    expect(resolveSidecar).not.toHaveBeenCalled();
  });
});

describe("splitAroundSurface", () => {
  it("splits around the form, ignoring case but not accents", () => {
    expect(splitAroundSurface("Mía es la culpa.", "mía")).toEqual([
      "",
      "Mía",
      " es la culpa.",
    ]);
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
