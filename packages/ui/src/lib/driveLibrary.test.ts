import { describe, expect, it } from "vitest";
import {
  assembleDriveEpisodes,
  driveCopyOf,
  driveLibraryEpisode,
  driveFileIdsOf,
  mergeLibrary,
  loadDriveLibrary,
  trashDriveEpisode,
  type DriveEpisode,
  type LibraryEpisode,
} from "./driveLibrary";
import type { DriveFile } from "./drive";
import type { EpisodeSummary } from "./types";

function file(
  over: Partial<DriveFile> & { appProperties: DriveFile["appProperties"] },
): DriveFile {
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
      file({
        id: "sidecar-1",
        appProperties: {
          saviV: "1",
          saviType: "sidecar",
          saviCaptureId: "netflix_81",
        },
      }),
      file({
        id: "subs-1",
        appProperties: {
          saviV: "1",
          saviType: "subtitles",
          saviCaptureId: "netflix_81",
        },
      }),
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

  it(
    "restores full identities from description when Drive properties are " +
      "fitted",
    () => {
      const fullCaptureId = `capture:${"長".repeat(100)}`;
      const fullEpisodeId = `番組/${"話".repeat(100)}`;
      const fittedCaptureId = "capture:長~deadbeef";
      const eps = assembleDriveEpisodes([
        file({
          id: "audio-long",
          description: JSON.stringify({
            saviCaptureId: fullCaptureId,
            saviEpisodeId: fullEpisodeId,
          }),
          appProperties: {
            saviV: "1",
            saviType: "audio",
            saviCaptureId: fittedCaptureId,
            saviEpisodeId: "番組/話~cafebabe",
            saviLang: "ja",
          },
        }),
        file({
          id: "sidecar-long",
          appProperties: {
            saviV: "1",
            saviType: "sidecar",
            saviCaptureId: fittedCaptureId,
          },
        }),
      ]);

      expect(eps[0]).toMatchObject({
        captureId: fullCaptureId,
        episodeId: fullEpisodeId,
      });
    },
  );

  it(
    "recovers a fitted legacy episode path from its Drive folder and " +
      "filename",
    () => {
      const eps = assembleDriveEpisodes([
        file({
          id: "audio-legacy",
          name: "完全版.m4a",
          parentName: "番組完全版",
          appProperties: {
            saviV: "1",
            saviType: "audio",
            saviCaptureId: "capture:長~deadbeef",
            saviEpisodeId: "番組/話~cafebabe",
            saviLang: "ja",
          },
        }),
        file({
          id: "sidecar-legacy",
          name: "完全版.sidecar.json",
          parentName: "番組完全版",
          appProperties: {
            saviV: "1",
            saviType: "sidecar",
            saviCaptureId: "capture:長~deadbeef",
            saviEpisodeId: "番組/話~cafebabe",
          },
        }),
      ]);

      expect(eps[0].episodeId).toBe("番組完全版/完全版");
    },
  );

  it("omits an episode missing audio or sidecar (mid-upload window)", () => {
    const sidecarOnly = [
      file({
        id: "s",
        appProperties: { saviV: "1", saviType: "sidecar", saviCaptureId: "c1" },
      }),
    ];
    expect(assembleDriveEpisodes(sidecarOnly)).toHaveLength(0);
  });

  it("resolves a duplicate (captureId, kind) to the oldest createdTime", () => {
    const files: DriveFile[] = [
      file({
        id: "audio-new",
        createdTime: "2026-02-01T00:00:00Z",
        appProperties: {
          saviV: "1",
          saviType: "audio",
          saviCaptureId: "c1",
          saviEpisodeId: "S/E",
          saviLang: "ja",
        },
      }),
      file({
        id: "audio-old",
        createdTime: "2026-01-01T00:00:00Z",
        appProperties: {
          saviV: "1",
          saviType: "audio",
          saviCaptureId: "c1",
          saviEpisodeId: "S/E",
          saviLang: "ja",
        },
      }),
      file({
        id: "sidecar",
        appProperties: { saviV: "1", saviType: "sidecar", saviCaptureId: "c1" },
      }),
    ];
    const eps = assembleDriveEpisodes(files);
    expect(eps[0].audioFileId).toBe("audio-old");
  });

  it("ignores files without savi appProperties", () => {
    expect(assembleDriveEpisodes([file({ appProperties: {} })])).toHaveLength(
      0,
    );
  });
});

it(
  "backfills recovered legacy episode " + "paths into Drive descriptions",
  async () => {
    const files = [
      file({
        id: "legacy-audio",
        name: "完全版.m4a",
        parentName: "番組完全版",
        appProperties: {
          saviV: "1",
          saviType: "audio",
          saviCaptureId: "capture:長~deadbeef",
          saviEpisodeId: "番組/話~cafebabe",
          saviLang: "ja",
        },
      }),
      file({
        id: "legacy-sidecar",
        name: "完全版.sidecar.json",
        parentName: "番組完全版",
        appProperties: {
          saviV: "1",
          saviType: "sidecar",
          saviCaptureId: "capture:長~deadbeef",
          saviEpisodeId: "番組/話~cafebabe",
        },
      }),
    ];
    const updates: Array<{ id: string; description?: string }> = [];

    const episodes = await loadDriveLibrary({
      listSaviFiles: async () => files,
      updateMetadata: async (id, metadata) => {
        updates.push({ id, description: metadata.description });
      },
    });

    expect(episodes[0].episodeId).toBe("番組完全版/完全版");
    expect(updates).toEqual([
      {
        id: "legacy-audio",
        description: JSON.stringify({ saviEpisodeId: "番組完全版/完全版" }),
      },
      {
        id: "legacy-sidecar",
        description: JSON.stringify({ saviEpisodeId: "番組完全版/完全版" }),
      },
    ]);
  },
);

it(
  "still restores a legacy episode " + "when metadata repair is unavailable",
  async () => {
    const files = [
      file({
        id: "legacy-audio",
        name: "完全版.m4a",
        parentName: "番組完全版",
        appProperties: {
          saviV: "1",
          saviType: "audio",
          saviCaptureId: "c~1",
          saviEpisodeId: "番組/話~1",
          saviLang: "ja",
        },
      }),
      file({
        id: "legacy-sidecar",
        name: "完全版.sidecar.json",
        parentName: "番組完全版",
        appProperties: {
          saviV: "1",
          saviType: "sidecar",
          saviCaptureId: "c~1",
          saviEpisodeId: "番組/話~1",
        },
      }),
    ];
    const episodes = await loadDriveLibrary({
      listSaviFiles: async () => files,
      updateMetadata: async () => {
        throw Error("Drive write unavailable");
      },
    });
    expect(episodes.map((episode) => episode.episodeId)).toEqual([
      "番組完全版/完全版",
    ]);
  },
);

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

  it(
    "hides a Drive episode only when the " +
      "SAME capture id is present locally",
    () => {
      const merged = mergeLibrary(
        [localEp("Show/Ep1", "cap-1")],
        [driveEp("Show/Ep1", "cap-1"), driveEp("Show/Ep2", "cap-2")],
      );
      expect(merged.map((e) => e.id)).toEqual(["Show/Ep1", "Show/Ep2"]);
      expect(merged.find((e) => e.id === "Show/Ep1")!.source).toBe("daemon");
      expect(merged.find((e) => e.id === "Show/Ep2")!.source).toBe("drive");
    },
  );

  it(
    "deduplicates a long full capture id " +
      "instead of its fitted property key",
    () => {
      const captureId = `capture:${"長".repeat(100)}`;
      const episodeId = `番組/${"話".repeat(100)}`;
      expect(
        mergeLibrary(
          [localEp(episodeId, captureId)],
          [driveEp(episodeId, captureId)],
        ),
      ).toHaveLength(1);
    },
  );

  it(
    "shows BOTH when a new local episode reclaimed a synced episode's freed " +
      "path",
    () => {
      // The old episode (cap-old) is in Drive at Show/Ep1; a new, distinct
      // local episode (cap-new) reclaimed the freed Show/Ep1 path. The old one
      // must NOT be covered up — different capture ids, so both stay visible.
      const merged = mergeLibrary(
        [localEp("Show/Ep1", "cap-new")],
        [driveEp("Show/Ep1", "cap-old")],
      );
      expect(merged).toHaveLength(2);
      expect(merged.map((e) => e.source).sort()).toEqual(["daemon", "drive"]);
    },
  );

  it(
    "falls back to path dedup for a legacy " +
      "local episode with no capture id",
    () => {
      const merged = mergeLibrary(
        [localEp("ingest1", null)],
        [driveEp("ingest1", "ingest:ingest1")],
      );
      expect(merged).toHaveLength(1);
      expect(merged[0].source).toBe("daemon");
    },
  );

  it("tags every local episode as daemon-sourced", () => {
    const merged = mergeLibrary([localEp("Show/Ep1", "cap-1")], []);
    expect(merged.every((e) => e.source === "daemon")).toBe(true);
  });
});

const driveEp = (over: Partial<DriveEpisode> = {}): DriveEpisode => ({
  captureId: "netflix_1",
  episodeId: "GO/S01E01",
  lang: "es",
  title: "S01E01",
  lineCount: 400,
  durationMs: 1_400_000,
  show: "GO",
  showId: "netflix:80209013",
  createdAtMs: 1_753_000_000_000,
  audioFileId: "a1",
  sidecarFileId: "s1",
  subtitlesFileId: "t1",
  recapFileId: "r1",
  ...over,
});

const localEp = (over: Partial<LibraryEpisode> = {}): LibraryEpisode => ({
  id: "GO/S01E01",
  title: "S01E01",
  lang: "es",
  lineCount: 400,
  durationMs: 1_400_000,
  takeCount: 1,
  captureId: "netflix_1",
  source: "daemon",
  ...over,
});

describe("driveCopyOf", () => {
  it("finds the synced twin of a local episode", () => {
    // `mergeLibrary` hides the Drive row and keeps the daemon one, so deleting
    // needs to find the twin again — otherwise the cloud copy survives and the
    // row reappears.
    const drive = [driveEp({ captureId: "other" }), driveEp()];
    expect(driveCopyOf(localEp(), drive)?.audioFileId).toBe("a1");
  });

  it("matches on captureId, never the display path", () => {
    // Library paths are recycled once freed, so a path match could delete a
    // DIFFERENT episode's cloud files.
    const drive = [
      driveEp({ captureId: "someone-else", episodeId: "GO/S01E01" }),
    ];
    expect(
      driveCopyOf(localEp({ captureId: "netflix_1" }), drive),
    ).toBeUndefined();
  });

  it("returns the row's own payload for a drive-sourced episode", () => {
    const ep = driveEp();
    expect(driveCopyOf({ ...localEp(), source: "drive", drive: ep }, [])).toBe(
      ep,
    );
  });

  it("is undefined for a legacy episode with no capture id", () => {
    expect(
      driveCopyOf(localEp({ captureId: null }), [driveEp()]),
    ).toBeUndefined();
  });

  it("is undefined when nothing is synced", () => {
    expect(driveCopyOf(localEp(), [])).toBeUndefined();
  });
});

describe("trashDriveEpisode", () => {
  it("trashes every file of the episode", () => {
    expect(driveFileIdsOf(driveEp())).toEqual(["a1", "s1", "t1", "r1"]);
  });

  it("skips the files a partial upload never created", () => {
    // Subtitles and recap are optional; a missing one must not be sent as an
    // empty id (which would 404 and abort the rest).
    expect(
      driveFileIdsOf(driveEp({ subtitlesFileId: null, recapFileId: null })),
    ).toEqual(["a1", "s1"]);
  });

  it("trashes all four and reports success", async () => {
    const seen: string[] = [];
    const res = await trashDriveEpisode(
      {
        trashFile: async (id) => {
          seen.push(id);
        },
      },
      driveEp(),
    );
    expect(seen).toEqual(["a1", "s1", "t1", "r1"]);
    expect(res).toEqual({ trashed: 4, failed: [] });
  });

  it("keeps going when one file fails, and names it", async () => {
    // One already-deleted file must not strand the other three in the user's
    // Drive — that is the state that leaves a half-deleted episode behind.
    const res = await trashDriveEpisode(
      {
        trashFile: async (id) => {
          if (id === "s1") throw new Error("404");
        },
      },
      driveEp(),
    );
    expect(res.trashed).toBe(3);
    expect(res.failed).toEqual(["s1"]);
  });
});

describe("driveLibraryEpisode", () => {
  it("carries the capture id onto the library row", () => {
    // It didn't, and the delete button's list update keyed on it — so
    // `d.captureId !== undefined` matched every file and removed none. The row
    // survived until the view was remounted.
    const row = driveLibraryEpisode(driveEp({ captureId: "netflix_7" }));
    expect(row.captureId).toBe("netflix_7");
    expect(row.source).toBe("drive");
  });

  it("keeps a drive row filterable by capture id", () => {
    const rows = [driveEp({ captureId: "a" }), driveEp({ captureId: "b" })].map(
      driveLibraryEpisode,
    );
    expect(
      rows.filter((r) => r.captureId !== "a").map((r) => r.captureId),
    ).toEqual(["b"]);
  });
});

it(
  "uses the current Drive file IDs when " + "a saved native revision is older",
  () => {
    const saved = {
      captureId: "same",
      episodeId: "old path",
      audioFileId: "old-a",
      sidecarFileId: "old-s",
    } as DriveEpisode;
    const current = {
      ...saved,
      episodeId: "new path",
      audioFileId: "new-a",
      sidecarFileId: "new-s",
    };
    expect(driveCopyOf(driveLibraryEpisode(saved), [current])).toBe(current);
  },
);
