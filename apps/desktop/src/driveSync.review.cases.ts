import {
  FakeDrive,
  daemonFetch,
  deps,
  KINDS,
  md5For,
} from "./driveSync.testFixtures";
import { describe, expect, it, vi } from "vitest";
import {
  coverageAddedMs,
  driveSyncCycle,
  startDriveSyncLoop,
  sidecarSpans,
} from "./driveSync";
import type { DriveFile } from "@savi/ui";
import * as ui from "@savi/ui";
import { DriveError } from "@savi/ui";

describe("driveSyncCycle show identity", () => {
  const showEpisode = {
    captureId: "netflix_81",
    id: "Show/Ep1",
    title: "Ep 1",
    lang: "es",
    lineCount: 5,
    durationMs: 60000,
    show: "Go! Vive a tu Manera",
    showId: "netflix:80209013",
  };

  it("stamps saviShow/saviShowId on freshly uploaded audio", async () => {
    const drive = new FakeDrive();
    const { fetchFn } = daemonFetch({ episodes: [showEpisode] });
    await driveSyncCycle(deps({ drive, fetchFn }));
    const audio = drive.created.find((c) => c.name === "Ep1.m4a")!;
    expect(audio.props.saviShow).toBe("Go! Vive a tu Manera");
    expect(audio.props.saviShowId).toBe("netflix:80209013");
  });

  it(
    "backfills show identity onto " +
      "already-synced files without re-uploading",
    async () => {
      const existing: DriveFile[] = KINDS.map((kind) => ({
        id: `remote-${kind}`,
        name: kind,
        md5Checksum: md5For(kind),
        createdTime: "2026-01-01T00:00:00Z",
        // Uploaded before the show identity existed (or under the old name).
        appProperties: {
          saviV: "1",
          saviType: kind,
          saviCaptureId: "netflix_81",
        },
      }));
      const drive = new FakeDrive({ list: existing });
      const { fetchFn } = daemonFetch({ episodes: [showEpisode] });
      const r = await driveSyncCycle(deps({ drive, fetchFn }));

      expect(r.uploaded).toBe(0);
      expect(drive.created).toHaveLength(0);
      const audioPatch = drive.metadataUpdates.find(
        (u) => u.id === "remote-audio",
      );
      expect(audioPatch?.props?.saviShowId).toBe("netflix:80209013");
      expect(audioPatch?.props?.saviShow).toBe("Go! Vive a tu Manera");
      expect(r.deleted).toBe(1);
    },
  );
});

describe("driveSyncCycle backoff", () => {
  it("flags a rate limit and does not delete", async () => {
    const drive = new FakeDrive({ rateLimitOnList: true });
    const { fetchFn, calls } = daemonFetch({});
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(r.rateLimited).toBe(true);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });
});

describe("coverageAddedMs", () => {
  const s = (a: number, b: number) => ({ sourceStartMs: a, sourceEndMs: b });

  it(
    "is zero when the incoming spans add " +
      "nothing — the duplicate-take case",
    () => {
      // Our own last upload: a subset of what we now hold locally.
      expect(
        coverageAddedMs(
          [s(0, 1_000_000)],
          [s(0, 1_000_000), s(2_000_000, 2_500_000)],
        ),
      ).toBe(0);
      expect(coverageAddedMs([s(100, 900)], [s(0, 1_000)])).toBe(0);
      expect(coverageAddedMs([], [s(0, 1_000)])).toBe(0);
    },
  );

  it("counts only the part that is genuinely new", () => {
    expect(coverageAddedMs([s(0, 2_000)], [s(0, 1_000)])).toBe(1_000);
    // A hole in the middle of what we have.
    expect(coverageAddedMs([s(0, 3_000)], [s(0, 1_000), s(2_000, 3_000)])).toBe(
      1_000,
    );
    // Disjoint before and after.
    expect(
      coverageAddedMs([s(0, 500), s(4_000, 4_500)], [s(1_000, 2_000)]),
    ).toBe(1_000);
  });

  it("treats an empty local library as all-new", () => {
    expect(coverageAddedMs([s(0, 1_000)], [])).toBe(1_000);
  });

  it("is not fooled by unsorted or overlapping input", () => {
    expect(coverageAddedMs([s(2_000, 3_000), s(0, 1_000)], [s(0, 3_000)])).toBe(
      0,
    );
    expect(coverageAddedMs([s(0, 2_000), s(1_000, 3_000)], [s(0, 1_000)])).toBe(
      2_000,
    );
  });
});

describe("sidecarSpans", () => {
  it("reads the spans a sidecar carries", () => {
    expect(
      sidecarSpans('{"spans":[{"sourceStartMs":10,"sourceEndMs":20}]}'),
    ).toEqual([{ sourceStartMs: 10, sourceEndMs: 20 }]);
  });

  it("returns null for anything it cannot read, so the caller imports", () => {
    // Never guess "covers nothing" from a parse failure — that would silently
    // drop cloud audio this device does not have.
    expect(sidecarSpans("content-sidecar")).toBeNull();
    expect(sidecarSpans("{}")).toBeNull();
    expect(sidecarSpans('{"spans":"nope"}')).toBeNull();
  });
});

describe("driveSyncCycle kept-local accounting", () => {
  it("counts a 409 refusal as keptLocal, not failed", async () => {
    // A multi-take episode: fully uploaded and verified, but the daemon will
    // not discard a store whose takes are not in the cloud. Nothing went
    // wrong — yet before this the cycle reported 0 deleted, 0 failed, and
    // retried every minute in silence.
    const { fetchFn } = daemonFetch({ deleteStatus: 409 });
    const drive = new FakeDrive();
    const r = await driveSyncCycle(deps({ drive, fetchFn }));

    expect(r.uploaded).toBeGreaterThan(0);
    expect(r.keptLocal).toBe(1);
    expect(r.deleted).toBe(0);
    expect(r.failed).toBe(0);
  });

  it("still counts a non-409 delete failure as failed", async () => {
    const { fetchFn } = daemonFetch({ deleteStatus: 500 });
    const r = await driveSyncCycle(deps({ drive: new FakeDrive(), fetchFn }));
    expect(r.failed).toBe(1);
    expect(r.keptLocal).toBe(0);
    expect(r.deleted).toBe(0);
  });
});

describe("appProperties byte fitting", () => {
  // The episode that broke Drive sync for three weeks: Google caps every
  // custom property at 124 bytes of UTF-8 (key + value), the old truncation
  // counted CHARS, and Japanese is 3 bytes a character — the upload died with
  // 403 propertyLengthLimitExceeded on every cycle, classified as a rate
  // limit, backed off, and retried forever.
  const JA_EPISODE =
    "19番目のカルテ/S01E01 その医師が、人を、医療を、変えていく──総合診療医を描く新医療ドラマ - ja - 日本語 [CC].nfvtt";
  const bytes = (s: string): number => new TextEncoder().encode(s).length;

  it(
    "keeps every fitted property within Drive's 124-byte cap for the " +
      "episode that broke sync",
    async () => {
      const { fitId, fitProp } = await import("./driveSync");
      for (const [key, fit] of [
        ["saviCaptureId", fitId],
        ["saviEpisodeId", fitId],
        ["saviTitle", fitProp],
        ["saviShow", fitProp],
        ["saviShowId", fitId],
      ] as const) {
        const value = fit(
          key,
          key === "saviCaptureId" ? `ingest:${JA_EPISODE}` : JA_EPISODE,
        );
        expect(bytes(key) + bytes(value)).toBeLessThanOrEqual(124);
      }
    },
  );

  it(
    "passes short values through untouched — existing Latin stamps keep " +
      "their identity",
    async () => {
      const { fitId, fitProp } = await import("./driveSync");
      expect(fitId("saviCaptureId", "ingest:Show/S01E01.srt")).toBe(
        "ingest:Show/S01E01.srt",
      );
      expect(fitProp("saviTitle", "Episode 9")).toBe("Episode 9");
    },
  );

  it(
    "keeps distinct long ids distinct — ids are JOIN KEYS, a shared prefix " +
      "must not collide",
    async () => {
      const { fitId } = await import("./driveSync");
      const stem = "ながい".repeat(40); // 360 bytes of shared prefix
      const a = fitId("saviCaptureId", `${stem}A`);
      const b = fitId("saviCaptureId", `${stem}B`);
      expect(a).not.toBe(b);
      // Deterministic: the stamped value and every later lookup must agree.
      expect(fitId("saviCaptureId", `${stem}A`)).toBe(a);
      expect(a).toMatch(/~[0-9a-f]{8}$/);
    },
  );

  it(
    "carries full long identities " + "losslessly outside fitted properties",
    async () => {
      const { identityDescription } = await import("./driveSync");
      const captureId = `capture:${"長".repeat(100)}`;
      const episodeId = `番組/${"話".repeat(100)}`;
      expect(JSON.parse(identityDescription(captureId, episodeId))).toEqual({
        saviCaptureId: captureId,
        saviEpisodeId: episodeId,
      });
    },
  );

  it("never cuts a character in half", async () => {
    const { fitProp } = await import("./driveSync");
    const fitted = fitProp("saviTitle", "字".repeat(200));
    // A clean cut re-encodes losslessly; a split code point would produce
    // replacement characters and change the byte length.
    expect(new TextDecoder().decode(new TextEncoder().encode(fitted))).toBe(
      fitted,
    );
    expect(bytes(fitted)).toBeLessThanOrEqual(124 - bytes("saviTitle"));
  });
});

describe("Drive loop diagnostics", () => {
  function setup() {
    vi.stubGlobal("window", {
      setInterval: vi.fn(),
      clearInterval: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("document", new EventTarget());
    return vi.spyOn(ui, "setDriveSyncStatus");
  }

  it("drops a stopped account's late upload failure", async () => {
    const status = setup();
    const drive = new FakeDrive();
    let reject!: (reason: Error) => void;
    vi.spyOn(drive, "resumableCreate").mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    const stop = startDriveSyncLoop(deps({ drive }));
    let stopNext: (() => void) | undefined;
    try {
      await vi.waitFor(() => expect(reject).toBeDefined());
      stop();
      stopNext = startDriveSyncLoop(deps({}));
      await vi.waitFor(() =>
        expect(status).toHaveBeenLastCalledWith(
          expect.objectContaining({ active: false, note: null }),
        ),
      );
      const count = status.mock.calls.length;
      reject(new DriveError(403, "denied", "insufficientFilePermissions"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(status).toHaveBeenCalledTimes(count);
    } finally {
      if (stopNext) stopNext();
      else stop();
      status.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("shows throttling alongside the first recording failure", async () => {
    const status = setup();
    const drive = new FakeDrive();
    const episodes = ["A/Ep1", "B/Ep1"].map((id) => ({
      id,
      title: "Ep1",
      lang: "ja",
      lineCount: 5,
      durationMs: 60000,
    }));
    const { fetchFn } = daemonFetch({ episodes });
    const fail = () =>
      vi
        .spyOn(drive, "resumableCreate")
        .mockRejectedValueOnce(new Error("offline"))
        .mockRejectedValueOnce(new DriveError(429, "slow down", null));
    fail();
    const options = deps({ drive, fetchFn });
    expect(await driveSyncCycle(options)).toMatchObject({
      failed: 1,
      rateLimited: true,
    });
    fail();
    const stop = startDriveSyncLoop(options);
    try {
      await vi.waitFor(() => expect(status).toHaveBeenCalledTimes(2));
      const note = status.mock.calls[1]?.[0].note;
      expect(note).toContain("local files were kept");
      expect(note).toContain("rate limit");
      expect(note).not.toContain("will still be tried");
    } finally {
      stop();
      expect(status).toHaveBeenLastCalledWith(
        expect.objectContaining({ note: null, lastUploadedAtMs: null }),
      );
      status.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

it.each([1, 4])(
  "keeps the local episode when stopped during upload %i",
  async (at) => {
    const drive = new FakeDrive();
    const { fetchFn, calls } = daemonFetch({});
    const create = drive.resumableCreate.bind(drive);
    let stopped = false;
    vi.spyOn(drive, "resumableCreate").mockImplementation(async (...args) => {
      const uploaded = await create(...args);
      if (drive.created.length === at) stopped = true;
      return uploaded;
    });
    const r = await driveSyncCycle(deps({ drive, fetchFn }), () => stopped);
    expect(drive.created).toHaveLength(at);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    expect(r.deleted).toBe(0);
  },
);
describe("review preparation before Drive reclamation", () => {
  it.each([false, "failure"])(
    "retains verified uploads while preparation is pending: %s",
    async (outcome) => {
      const { fetchFn, calls } = daemonFetch({});
      const result = await driveSyncCycle(
        deps({
          fetchFn,
          beforeReclaim: async () => {
            if (outcome === "failure") throw new Error("offline");
            return false;
          },
        }),
      );
      expect(result.uploaded).toBe(4);
      expect(result.keptLocal).toBe(1);
      expect(result.deleted).toBe(0);
      expect(calls.some((c) => c.method === "DELETE")).toBe(false);
      expect(result.note).toContain("vocabulary preparation");
    },
  );
  it("reclaims after acknowledgment", async () => {
    const result = await driveSyncCycle(
      deps({ beforeReclaim: async () => true }),
    );
    expect(result.deleted).toBe(1);
  });
  it("retains files when account changes during preparation", async () => {
    const { fetchFn, calls } = daemonFetch({});
    let token = "first";
    const result = await driveSyncCycle(
      deps({
        fetchFn,
        cloudToken: () => token,
        beforeReclaim: async () => {
          token = "second";
          return true;
        },
      }),
    );
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(result.deleted).toBe(0);
    expect(result.keptLocal).toBe(1);
  });

  it("keeps an episode opened during preparation", async () => {
    const { fetchFn, calls } = daemonFetch({});
    const open: string[] = [];
    const result = await driveSyncCycle(
      deps({
        fetchFn,
        openEpisodes: () => open,
        beforeReclaim: async (episode) => {
          open.push(episode.id);
          return true;
        },
      }),
    );
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(result.deleted).toBe(0);
    expect(result.keptLocal).toBe(1);
  });
});
