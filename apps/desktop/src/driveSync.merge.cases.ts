import {
  FakeDrive,
  daemonFetch,
  manifest,
  deps,
  bytesFor,
  KINDS,
  md5For,
  sha256For,
} from "./driveSync.testFixtures";
import { describe, expect, it } from "vitest";
import { driveSyncCycle } from "./driveSync";
import type { DriveFile, SyncManifest } from "@savi/ui";

describe("driveSyncCycle merge-back", () => {
  /**
   * A cloud copy (audio+sidecar) whose audio md5 differs from the local build.
   */
  const cloudFiles = (): DriveFile[] => [
    {
      id: "cloud-audio",
      name: "Ep1.m4a",
      md5Checksum: "cloud-md5",
      createdTime: "2026-07-20T00:00:00Z",
      appProperties: {
        saviV: "1",
        saviType: "audio",
        saviCaptureId: "netflix_81",
      },
    },
    {
      id: "cloud-sidecar",
      name: "Ep1.sidecar.json",
      md5Checksum: "cloud-sidecar-md5",
      createdTime: "2026-07-20T00:00:00Z",
      appProperties: {
        saviV: "1",
        saviType: "sidecar",
        saviCaptureId: "netflix_81",
      },
    },
  ];
  const media = {
    "cloud-audio": new TextEncoder().encode("cloud-bytes"),
    "cloud-sidecar": '{"spans":[]}',
  };

  it(
    "imports the differing cloud copy as a take, then uploads the merged " +
      "build",
    async () => {
      const drive = new FakeDrive({ list: cloudFiles(), media });
      const { fetchFn, calls, importBodies } = daemonFetch({});
      const r = await driveSyncCycle(deps({ drive, fetchFn }));

      // The import carried the cloud sidecar + audio and its md5 as the dedup
      // key.
      expect(importBodies).toHaveLength(1);
      expect(importBodies[0]).toMatchObject({
        sourceMd5: "cloud-md5",
        sidecarJson: '{"spans":[]}',
      });
      expect(importBodies[0].createdAtMs).toBe(
        Date.parse("2026-07-20T00:00:00Z"),
      );
      expect(typeof importBodies[0].audioBase64).toBe("string");

      // Recheck the merged files after reading the summary, then acknowledge
      // the verified manifest after the in-place upload.
      const manifests = calls.filter((c) => c.url.endsWith("/sync-manifest"));
      expect(manifests.map((c) => c.method)).toEqual([
        "GET",
        "GET",
        "GET",
        "DELETE",
      ]);
      expect(drive.updated).toContain("cloud-audio");
      expect(r.deleted).toBe(1);

      // The import strictly precedes every upload byte-fetch.
      const importIdx = calls.findIndex((c) => c.url.includes("/takes/import"));
      const firstByteFetch = calls.findIndex(
        (c) => c.method === "GET" && c.url.endsWith("/audio"),
      );
      expect(importIdx).toBeGreaterThan(-1);
      expect(importIdx).toBeLessThan(firstByteFetch);
    },
  );

  it("publishes merged counts after a short recapture", async () => {
    const drive = new FakeDrive({ list: cloudFiles(), media });
    const merged = {
      id: "Show/Ep1",
      captureId: "netflix_81",
      title: "Ep 1",
      lang: "ja",
      durationMs: 2571107,
      lineCount: 710,
    };
    const { fetchFn } = daemonFetch({ episodesAfterImport: [merged] });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(
      drive.uploadMetadata.find((f) => f.id === "cloud-audio")?.props,
    ).toMatchObject({
      saviDurationMs: "2571107",
      saviLineCount: "710",
    });
    expect(r.deleted).toBe(1);
  });

  it.each(["unavailable", "missing", "replaced", "invalid"] as const)(
    "retains local and cloud files if the merged summary is %s",
    async (failure) => {
      const drive = new FakeDrive({ list: cloudFiles(), media });
      const { fetchFn, calls } = daemonFetch({
        episodeRefreshFails: failure === "unavailable",
        episodesAfterImport:
          failure === "missing"
            ? []
            : [
                {
                  id: "Show/Ep1",
                  captureId:
                    failure === "replaced" ? "netflix_other" : "netflix_81",
                  title: "Ep 1",
                  lang: "ja",
                  durationMs: failure === "invalid" ? -1 : 2571107,
                  lineCount: 710,
                },
              ],
      });
      const r = await driveSyncCycle(deps({ drive, fetchFn }));
      expect(r.failed).toBe(1);
      expect(drive.created).toHaveLength(0);
      expect(drive.updated).toHaveLength(0);
      expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    },
  );

  it.each(["audio", "sidecar"])("waits for merged %s", async (missing) => {
    const drive = new FakeDrive({ list: cloudFiles(), media });
    const files = manifest().files.filter((f) => f.kind !== missing);
    const { fetchFn, calls } = daemonFetch({
      manifestAfterImport: manifest({ files }),
    });
    await driveSyncCycle(deps({ drive, fetchFn }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(drive.created).toHaveLength(0);
    expect(drive.updated).toHaveLength(0);
  });

  it("skips a replacement capture at the original path", async () => {
    const drive = new FakeDrive({ list: cloudFiles(), media });
    const { fetchFn, calls } = daemonFetch({
      manifestAfterImport: manifest({ captureId: "netflix_other" }),
    });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(r.failed).toBe(1);
    expect(drive.created).toHaveLength(0);
    expect(drive.updated).toHaveLength(0);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("defers uploads if capture resumes during the merge", async () => {
    const drive = new FakeDrive({ list: cloudFiles(), media });
    const { fetchFn, calls } = daemonFetch({
      manifestAfterImport: manifest({ capturing: true }),
    });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(r.waiting).toBe(1);
    expect(drive.created).toHaveLength(0);
    expect(drive.updated).toHaveLength(0);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("never uploads or deletes past a failed merge", async () => {
    const drive = new FakeDrive({ list: cloudFiles(), media });
    const { fetchFn, calls } = daemonFetch({ importFails: true });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));

    expect(r.failed).toBe(1);
    expect(r.uploaded).toBe(0);
    expect(r.deleted).toBe(0);
    expect(drive.created).toHaveLength(0);
    expect(drive.updated).toHaveLength(0);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  const span = (a: number, b: number) => ({ sourceStartMs: a, sourceEndMs: b });
  const sidecarOf = (spans: ReturnType<typeof span>[]) =>
    JSON.stringify({ spans });
  /** A manifest whose sidecar CONTENT is `json`, so the fake's
   *  content-echoed-as-md5 upload verification still holds. */
  const manifestWithSidecar = async (json: string): Promise<SyncManifest> => {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(json),
    );
    const sha256 = Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    return manifest({
      files: KINDS.map((kind) =>
        kind === "sidecar"
          ? {
              kind,
              size: json.length,
              md5: json,
              sha256: sha256,
            }
          : {
              kind,
              size: bytesFor(kind).byteLength,
              md5: md5For(kind),
              sha256: sha256For[kind],
            },
      ),
    });
  };

  it.each([
    [null, '{"spans":[]}'],
    [undefined, '{"spans":[{}]}'],
    [null, '{"spans":[{"sourceStartMs":0,"sourceEndMs":5000}]}'],
  ] as const)("keeps conflicting legacy %s %s", async (id, cloud) => {
    const list = cloudFiles();
    for (const file of list) {
      file.appProperties!.saviCaptureId = "ingest:Show/Ep1";
    }
    const drive = new FakeDrive({
      list,
      media: { ...media, "cloud-sidecar": cloud },
    });
    const { fetchFn, importBodies, calls } = daemonFetch({
      episodes: [
        {
          id: "Show/Ep1",
          captureId: id,
          title: null,
          lang: "ja",
          lineCount: 5,
          durationMs: 60000,
        },
      ],
      localSidecarJson: sidecarOf([span(0, 1000)]),
      manifests: { "Show/Ep1": manifest({ captureId: id }) },
      importFails: true,
    });
    for (let i = 0; i < 2; i++) {
      await driveSyncCycle(deps({ drive, fetchFn }));
    }
    expect(importBodies).toHaveLength(0);
    expect(drive.updated).toHaveLength(0);
    expect(drive.created).toHaveLength(0);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it(
    "does NOT re-import our own stale " + "upload as a duplicate take",
    async () => {
      // The regression: a differing audio md5 means "cloud ≠ local", which is
      // ALSO true the moment we capture another take — our own upload goes
      // stale instantly. Importing on md5 alone added a redundant take every
      // cycle, and it compounded: each import changed the deliverable, so the
      // next cycle differed again. Real episodes reached eight and ten takes.
      const local = sidecarOf([span(0, 1_122_000), span(2_023_000, 2_560_000)]);
      const cloud = sidecarOf([span(0, 1_122_000)]); // a subset — adds nothing
      const drive = new FakeDrive({
        list: cloudFiles(),
        media: { ...media, "cloud-sidecar": cloud },
      });
      const { fetchFn, importBodies } = daemonFetch({
        rebuilt: true,
        localSidecarJson: local,
        manifests: { "Show/Ep1": await manifestWithSidecar(local) },
      });
      const r = await driveSyncCycle(deps({ drive, fetchFn }));
      const audio = drive.uploadMetadata.find((f) => f.id === "cloud-audio");
      expect(audio?.props.saviDurationMs).toBe("1000");
      expect(audio?.props.saviLineCount).toBe("1");

      expect(importBodies).toHaveLength(0);
      // Decided from the sidecar alone — the episode-sized audio was never
      // pulled.
      expect(drive.fetched).toContain("cloud-sidecar");
      expect(drive.fetched).not.toContain("cloud-audio");
      // The richer local build still replaces the stale cloud copy.
      expect(drive.updated).toContain("cloud-audio");
      expect(r.deleted).toBe(1);
    },
  );

  it(
    "still imports when the cloud " + "genuinely holds minutes we lack",
    async () => {
      const local = sidecarOf([span(0, 1_122_000)]);
      const cloud = sidecarOf([span(0, 1_122_000), span(2_023_000, 2_560_000)]);
      const drive = new FakeDrive({
        list: cloudFiles(),
        media: { ...media, "cloud-sidecar": cloud },
      });
      const { fetchFn, importBodies } = daemonFetch({
        localSidecarJson: local,
        manifests: { "Show/Ep1": await manifestWithSidecar(local) },
      });
      await driveSyncCycle(deps({ drive, fetchFn }));

      expect(importBodies).toHaveLength(1);
      expect(importBodies[0]).toMatchObject({
        sourceMd5: "cloud-md5",
        sidecarJson: cloud,
      });
      expect(drive.fetched).toContain("cloud-audio");
    },
  );

  it(
    "imports when the local sidecar can't be read, " + "rather than guessing",
    async () => {
      // Unreadable local coverage must never silently drop cloud audio.
      const cloud = sidecarOf([span(0, 1_122_000)]);
      const drive = new FakeDrive({
        list: cloudFiles(),
        media: { ...media, "cloud-sidecar": cloud },
      });
      // /sidecar → non-JSON bytes
      const { fetchFn, importBodies } = daemonFetch({});
      await driveSyncCycle(deps({ drive, fetchFn }));
      expect(importBodies).toHaveLength(1);
    },
  );

  it(
    "skips the merge when the cloud has " + "no sidecar to reconstruct from",
    async () => {
      // Audio-only cloud entry (mid-upload leftovers) → nothing to import;
      // normal update-in-place proceeds.
      const audioOnly = [cloudFiles()[0]];
      const drive = new FakeDrive({ list: audioOnly, media });
      const { fetchFn, importBodies } = daemonFetch({});
      const r = await driveSyncCycle(deps({ drive, fetchFn }));
      expect(importBodies).toHaveLength(0);
      expect(drive.updated).toContain("cloud-audio");
      expect(r.deleted).toBe(1);
    },
  );
});
