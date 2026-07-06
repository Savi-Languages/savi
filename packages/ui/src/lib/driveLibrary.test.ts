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
  const local: EpisodeSummary[] = [
    { id: "Show/Ep1", title: "Local Ep1", lang: "ja", lineCount: 10, durationMs: 1000, takeCount: 2 },
  ];
  const driveEp = (episodeId: string): DriveEpisode => ({
    captureId: `cap-${episodeId}`,
    episodeId,
    lang: "ja",
    title: `Drive ${episodeId}`,
    lineCount: 5,
    durationMs: 500,
    audioFileId: "a",
    sidecarFileId: "s",
    subtitlesFileId: null,
    recapFileId: null,
  });

  it("local wins on a display-id collision; distinct Drive episodes are added", () => {
    const merged = mergeLibrary(local, [driveEp("Show/Ep1"), driveEp("Show/Ep2")]);
    expect(merged.map((e) => e.id)).toEqual(["Show/Ep1", "Show/Ep2"]);
    const ep1 = merged.find((e) => e.id === "Show/Ep1")!;
    expect(ep1.source).toBe("daemon");
    expect(ep1.title).toBe("Local Ep1");
    const ep2 = merged.find((e) => e.id === "Show/Ep2")!;
    expect(ep2.source).toBe("drive");
    expect(ep2.drive?.audioFileId).toBe("a");
  });

  it("tags every local episode as daemon-sourced", () => {
    const merged = mergeLibrary(local, []);
    expect(merged.every((e) => e.source === "daemon")).toBe(true);
  });
});
