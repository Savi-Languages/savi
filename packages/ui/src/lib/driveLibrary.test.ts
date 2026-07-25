import { describe, expect, it } from "vitest";
import {
  assembleDriveEpisodes,
  mergeLibrary,
  type DriveEpisode,
} from "./driveLibrary";
import type { DriveFile } from "./drive";
import type { EpisodeSummary } from "./types";

function file(over: Partial<DriveFile> & { appProperties: DriveFile["appProperties"] }): DriveFile {
  return { id: "id", name: "n", ...over };
}

describe("assembleDriveEpisodes", () => {
  it("groups files by captureId and reads metadata off the audio file", () => {
    const files: DriveFile[] = [
      file({
        id: "audio-1",
        appProperties: {
          saviV: "1",
          saviType: "audio",
          saviCaptureId: "netflix_81",
          saviEpisodeId: "Show/Ep1",
          saviLang: "ja",
          saviTitle: "Ep 1",
          saviDurationMs: "60000",
          saviLineCount: "42",
        },
      }),
      file({ id: "sidecar-1", appProperties: { saviV: "1", saviType: "sidecar", saviCaptureId: "netflix_81" } }),
      file({ id: "subs-1", appProperties: { saviV: "1", saviType: "subtitles", saviCaptureId: "netflix_81" } }),
    ];
    const eps = assembleDriveEpisodes(files);
    expect(eps).toHaveLength(1);
    expect(eps[0]).toMatchObject({
      captureId: "netflix_81",
      episodeId: "Show/Ep1",
      lang: "ja",
      title: "Ep 1",
      durationMs: 60000,
      lineCount: 42,
      audioFileId: "audio-1",
      sidecarFileId: "sidecar-1",
      subtitlesFileId: "subs-1",
      recapFileId: null,
    });
  });

  it("omits an episode missing audio or sidecar (mid-upload window)", () => {
    const sidecarOnly = [
      file({ id: "s", appProperties: { saviV: "1", saviType: "sidecar", saviCaptureId: "c1" } }),
    ];
    expect(assembleDriveEpisodes(sidecarOnly)).toHaveLength(0);
  });

  it("resolves a duplicate (captureId, kind) to the oldest createdTime", () => {
    const files: DriveFile[] = [
      file({
        id: "audio-new",
        createdTime: "2026-02-01T00:00:00Z",
        appProperties: { saviV: "1", saviType: "audio", saviCaptureId: "c1", saviEpisodeId: "S/E", saviLang: "ja" },
      }),
      file({
        id: "audio-old",
        createdTime: "2026-01-01T00:00:00Z",
        appProperties: { saviV: "1", saviType: "audio", saviCaptureId: "c1", saviEpisodeId: "S/E", saviLang: "ja" },
      }),
      file({ id: "sidecar", appProperties: { saviV: "1", saviType: "sidecar", saviCaptureId: "c1" } }),
    ];
    const eps = assembleDriveEpisodes(files);
    expect(eps[0].audioFileId).toBe("audio-old");
  });

  it("ignores files without savi appProperties", () => {
    expect(assembleDriveEpisodes([file({ appProperties: {} })])).toHaveLength(0);
  });
});

describe("mergeLibrary", () => {
  const localEp = (id: string, captureId: string | null): EpisodeSummary => ({
    id,
    title: `Local ${id}`,
    lang: "ja",
    lineCount: 10,
    durationMs: 1000,
    takeCount: 1,
    captureId,
  });
  const driveEp = (episodeId: string, captureId: string): DriveEpisode => ({
    captureId,
    episodeId,
    lang: "ja",
    title: `Drive ${episodeId}`,
    lineCount: 5,
    durationMs: 500,
    show: null,
    showId: null,
    audioFileId: "a",
    sidecarFileId: "s",
    subtitlesFileId: null,
    recapFileId: null,
  });

  it("hides a Drive episode only when the SAME capture id is present locally", () => {
    const merged = mergeLibrary(
      [localEp("Show/Ep1", "cap-1")],
      [driveEp("Show/Ep1", "cap-1"), driveEp("Show/Ep2", "cap-2")],
    );
    expect(merged.map((e) => e.id)).toEqual(["Show/Ep1", "Show/Ep2"]);
    expect(merged.find((e) => e.id === "Show/Ep1")!.source).toBe("daemon");
    expect(merged.find((e) => e.id === "Show/Ep2")!.source).toBe("drive");
  });

  it("shows BOTH when a new local episode reclaimed a synced episode's freed path", () => {
    // The old episode (cap-old) is in Drive at Show/Ep1; a new, distinct local
    // episode (cap-new) reclaimed the freed Show/Ep1 path. The old one must NOT
    // be covered up — different capture ids, so both stay visible.
    const merged = mergeLibrary(
      [localEp("Show/Ep1", "cap-new")],
      [driveEp("Show/Ep1", "cap-old")],
    );
    expect(merged).toHaveLength(2);
    expect(merged.map((e) => e.source).sort()).toEqual(["daemon", "drive"]);
  });

  it("falls back to path dedup for a legacy local episode with no capture id", () => {
    const merged = mergeLibrary(
      [localEp("ingest1", null)],
      [driveEp("ingest1", "ingest:ingest1")],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].source).toBe("daemon");
  });

  it("tags every local episode as daemon-sourced", () => {
    const merged = mergeLibrary([localEp("Show/Ep1", "cap-1")], []);
    expect(merged.every((e) => e.source === "daemon")).toBe(true);
  });
});
