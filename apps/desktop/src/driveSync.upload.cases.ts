import {
  FakeDrive,
  daemonFetch,
  manifest,
  deps,
  res,
  KINDS,
  md5For,
} from "./driveSync.testFixtures";
import { describe, expect, it, vi } from "vitest";
import { driveSyncCycle } from "./driveSync";
import type { DriveFile } from "@savi/ui";

describe("driveSyncCycle upload", () => {
  it(
    "uploads every file (audio last), verifies, then deletes the local " +
      "episode",
    async () => {
      const drive = new FakeDrive();
      const { fetchFn, calls } = daemonFetch({});
      const r = await driveSyncCycle(deps({ drive, fetchFn }));

      expect(r.uploaded).toBe(4);
      expect(r.deleted).toBe(1);
      expect(r.failed).toBe(0);

      // Upload order: subtitles, recap, sidecar, audio (audio strictly last).
      expect(drive.created.map((c) => c.name)).toEqual([
        "Ep1.srt",
        "Ep1.recap.m4a",
        "Ep1.sidecar.json",
        "Ep1.m4a",
      ]);
      // Identity + metadata stamped on the audio file.
      const audio = drive.created.find((c) => c.name === "Ep1.m4a")!;
      expect(audio.props).toMatchObject({
        saviV: "1",
        saviType: "audio",
        saviCaptureId: "netflix_81",
        saviEpisodeId: "Show/Ep1",
        saviLang: "ja",
        saviDurationMs: "60000",
        saviLineCount: "5",
      });
      // The delete fires only after all uploads.
      const deleteCall = calls.find((c) => c.method === "DELETE");
      expect(deleteCall).toBeDefined();
    },
  );

  it(
    "NEVER deletes on a checksum mismatch, " + "and trashes the bad new file",
    async () => {
      const drive = new FakeDrive({ corrupt: true });
      const { fetchFn, calls } = daemonFetch({});
      const r = await driveSyncCycle(deps({ drive, fetchFn }));

      expect(r.deleted).toBe(0);
      expect(r.failed).toBe(1);
      expect(r.note).toContain("Drive verification failed");
      // the corrupt upload was trashed
      expect(drive.trashed.length).toBeGreaterThan(0);
      expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    },
  );

  it(
    "skips files already in Drive with a matching md5 but still deletes " +
      "when complete",
    async () => {
      // All four already present + matching → nothing re-uploaded, episode
      // deleted.
      const existing: DriveFile[] = KINDS.map((kind) => ({
        id: `remote-${kind}`,
        name: kind,
        md5Checksum: md5For(kind),
        createdTime: "2026-01-01T00:00:00Z",
        appProperties: {
          saviV: "1",
          saviType: kind,
          saviCaptureId: "netflix_81",
        },
      }));
      const drive = new FakeDrive({ list: existing });
      const { fetchFn, calls } = daemonFetch({});
      const r = await driveSyncCycle(deps({ drive, fetchFn }));

      expect(r.uploaded).toBe(0);
      expect(drive.created).toHaveLength(0);
      expect(r.deleted).toBe(1);
      expect(calls.some((c) => c.method === "DELETE")).toBe(true);
    },
  );

  function syncedFiles() {
    const existing: DriveFile[] = KINDS.map((kind) => ({
      id: `remote-${kind}`,
      name: kind,
      md5Checksum: md5For(kind),
      description: JSON.stringify({
        saviCaptureId: "netflix_81",
        saviEpisodeId: "Show/Ep1",
      }),
      appProperties: {
        saviV: "1",
        saviType: kind,
        saviCaptureId: "netflix_81",
        saviTitle: "New title",
        saviLang: "en",
        saviDurationMs: "1000",
        saviLineCount: "1",
      },
    }));

    return existing;
  }

  it("acknowledges the restored version it verified", async () => {
    const restored = manifest({
      captureId: null,
      restoreRevision: "restored-version",
    });
    const { fetchFn } = daemonFetch({
      episodes: [
        {
          id: restored.episodeId,
          captureId: null,
          title: "Ep 1",
          lang: "ja",
          durationMs: 60000,
          lineCount: 5,
        },
      ],
      manifests: { [restored.episodeId]: restored },
    });
    const acks: unknown[] = [];
    const r = await driveSyncCycle(
      deps({
        fetchFn: async (input, init) => {
          if (init?.method === "DELETE")
            acks.push(JSON.parse(String(init.body)));
          return fetchFn(input, init);
        },
      }),
    );
    expect(r.deleted).toBe(1);
    expect(acks).toEqual([
      {
        syncVersion: "verified-snapshot",
        captureId: null,
        restoreRevision: "restored-version",
        files: restored.files,
      },
    ]);
  });

  it("defers sync when only the restore revision changes", async () => {
    const { fetchFn, calls } = daemonFetch({});
    const drive = new FakeDrive();
    let reads = 0;
    const r = await driveSyncCycle(
      deps({
        drive,
        fetchFn: async (input, init) => {
          const response = await fetchFn(input, init);
          if (
            String(input).endsWith("/sync-manifest") &&
            (!init?.method || init.method === "GET") &&
            ++reads === 2
          ) {
            return res({
              ...(await response.json()),
              restoreRevision: "restored",
            });
          }
          return response;
        },
      }),
    );
    expect(r.waiting).toBe(1);
    expect(drive.created).toHaveLength(0);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("repairs counts when the initial listing and Drive agree", async () => {
    const existing = syncedFiles();
    const { fetchFn, calls } = daemonFetch({
      episodes: [
        {
          id: "Show/Ep1",
          captureId: "netflix_81",
          title: null,
          lang: "ja",
          lineCount: 1,
          durationMs: 1000,
        },
      ],
    });
    const drive = new FakeDrive({ list: existing });
    const r = await driveSyncCycle(
      deps({
        drive,
        fetchFn: async (input, init) => {
          const response = await fetchFn(input, init);
          if (
            String(input).endsWith("/v2/episodes") &&
            calls.filter(({ url }) => url.endsWith("/v2/episodes")).length === 2
          ) {
            const { episodes } = await response.json();
            return res({
              episodes: [{ ...episodes[0], lineCount: 5, durationMs: 60000 }],
            });
          }
          return response;
        },
      }),
    );
    expect(drive.metadataUpdates).toEqual([
      {
        id: "remote-audio",
        props: { saviDurationMs: "60000", saviLineCount: "5" },
      },
    ]);
    expect(r).toMatchObject({ uploaded: 0, deleted: 1 });
  });

  it("keeps local files if the account switches during repair", async () => {
    const drive = new FakeDrive({ list: syncedFiles() });
    const { fetchFn, calls } = daemonFetch({});
    let token = "account-a";
    vi.spyOn(drive, "updateMetadata").mockImplementationOnce(async () => {
      token = "account-b";
    });
    const r = await driveSyncCycle(
      deps({ drive, fetchFn, cloudToken: () => token }),
    );
    expect(r.deleted).toBe(0);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("defers a reclaimed episode path", async () => {
    const existing = syncedFiles();
    const drive = new FakeDrive({ list: existing });
    const { fetchFn, calls } = daemonFetch({
      // The listing and the later manifest refer to different captures.
      manifests: { "Show/Ep1": manifest({ captureId: "netflix_81" }) },
      episodes: [
        {
          id: "Show/Ep1",
          captureId: "other",
          title: null,
          lang: "ja",
          lineCount: 5,
          durationMs: 60000,
        },
      ],
    });
    const result = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(result.waiting).toBe(1);
    expect(drive.created).toHaveLength(0);
    expect(drive.metadataUpdates).toHaveLength(0);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("defers repair if the summary belongs to newer bytes", async () => {
    const drive = new FakeDrive({ list: syncedFiles() });
    const { fetchFn, calls } = daemonFetch({ changed: true, rebuilt: true });
    await driveSyncCycle(deps({ drive, fetchFn }));
    expect(drive.metadataUpdates).toHaveLength(0);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("conditions deletion on the files verified before a rebuild", async () => {
    const drive = new FakeDrive();
    const { fetchFn } = daemonFetch({ duringUpload: true });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(r.uploaded).toBe(KINDS.length);
    expect(r.keptLocal).toBe(1);
    expect(r.deleted).toBe(0);
  });

  it("refreshes counts for a sidecar-only rebuild", async () => {
    const list = syncedFiles();
    for (const file of list) {
      if (file.id === "remote-sidecar") file.md5Checksum = "old";
      if (file.id === "remote-audio") {
        file.appProperties!.saviDurationMs = "60000";
        file.appProperties!.saviLineCount = "5";
      }
    }
    const drive = new FakeDrive({ list });
    const { fetchFn } = daemonFetch({ rebuilt: true });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(drive.updated).toContain("remote-sidecar");
    expect(drive.metadataUpdates).toContainEqual({
      id: "remote-audio",
      props: { saviDurationMs: "1000", saviLineCount: "1" },
    });
    expect(r.deleted).toBe(1);
  });

  it("checks current counts before repairing matching audio", async () => {
    const drive = new FakeDrive({ list: syncedFiles() });
    const { fetchFn } = daemonFetch({ rebuilt: true });
    await driveSyncCycle(deps({ drive, fetchFn }));
    expect(drive.metadataUpdates).toHaveLength(0);
  });

  it("retries a count repair without replacing title or language", async () => {
    const existing = syncedFiles();
    const drive = new FakeDrive({ list: existing });
    vi.spyOn(drive, "updateMetadata").mockRejectedValueOnce(Error("retry"));
    const { fetchFn, calls } = daemonFetch({});
    await driveSyncCycle(deps({ drive, fetchFn }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await driveSyncCycle(deps({ drive, fetchFn }));
    const patch = drive.metadataUpdates.find((f) => f.id === "remote-audio");
    expect(patch?.props).toEqual({
      saviDurationMs: "60000",
      saviLineCount: "5",
    });
    expect(drive.updated).toHaveLength(0);
    expect(drive.created).toHaveLength(0);
  });

  it("updates (same fileId) when a remote file's md5 differs", async () => {
    const stale: DriveFile[] = [
      {
        id: "remote-audio",
        name: "Ep1.m4a",
        md5Checksum: "old-md5",
        createdTime: "2026-01-01T00:00:00Z",
        appProperties: {
          saviV: "1",
          saviType: "audio",
          saviCaptureId: "netflix_81",
        },
      },
    ];
    const drive = new FakeDrive({ list: stale });
    const r = await driveSyncCycle(deps({ drive }));

    expect(drive.updated).toContain("remote-audio"); // updated in place
    expect(drive.created.map((c) => c.name)).not.toContain("Ep1.m4a");
    expect(r.deleted).toBe(1);
  });
});

describe("driveSyncCycle skip rules", () => {
  it(
    "skips an episode with an active " + "capture (counts it as waiting)",
    async () => {
      const drive = new FakeDrive();
      const { fetchFn } = daemonFetch({
        manifests: { "Show/Ep1": manifest({ capturing: true }) },
      });
      const r = await driveSyncCycle(deps({ drive, fetchFn }));
      expect(r.uploaded).toBe(0);
      expect(r.waiting).toBe(1);
      expect(drive.created).toHaveLength(0);
    },
  );

  it(
    "defers the verified-delete while " + "the player has the episode open",
    async () => {
      // Reclaiming under an open player leaves it staring at daemon 404s
      // ("0 lines · 0:00", play errors). Uploads still run — only the
      // destructive step waits for the user to navigate away.
      const drive = new FakeDrive();
      const { fetchFn, calls } = daemonFetch({});
      const r = await driveSyncCycle(
        deps({ drive, fetchFn, openEpisodes: () => ["Show/Ep1"] }),
      );
      expect(r.uploaded).toBe(4);
      expect(r.deleted).toBe(0);
      expect(r.keptLocal).toBe(1);
      expect(r.failed).toBe(0);
      expect(calls.find((c) => c.method === "DELETE")).toBeUndefined();
    },
  );

  it("deletes as usual when the open episode is a different one", async () => {
    const drive = new FakeDrive();
    const { fetchFn } = daemonFetch({});
    const r = await driveSyncCycle(
      deps({ drive, fetchFn, openEpisodes: () => ["Other/Ep9"] }),
    );
    expect(r.deleted).toBe(1);
    expect(r.keptLocal).toBe(0);
  });

  it(
    "syncs a just-finished episode " + "immediately — no quiescence window",
    async () => {
      // Merge-back made early sync safe: a re-capture pulls the cloud copy back
      // in, so waiting 10 minutes buys nothing anymore.
      const now = 1_000_000_000;
      const drive = new FakeDrive();
      const { fetchFn } = daemonFetch({
        manifests: { "Show/Ep1": manifest({ lastTakeAtMs: now - 5_000 }) },
      });
      const r = await driveSyncCycle(deps({ drive, fetchFn, now: () => now }));
      expect(r.uploaded).toBe(4);
      expect(r.deleted).toBe(1);
      expect(r.waiting).toBe(0);
    },
  );

  it("skips an episode missing audio or sidecar", async () => {
    const drive = new FakeDrive();
    const partial = manifest({
      files: [{ kind: "sidecar", size: 1, md5: md5For("sidecar") }],
    });
    const { fetchFn } = daemonFetch({ manifests: { "Show/Ep1": partial } });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(r.uploaded).toBe(0);
  });
});
