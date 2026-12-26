// driveSyncCycle tests over a fake Drive + scripted daemon fetch.
//
// Drive and daemon fixtures use real binary checksums. A corrupt transfer
// is simulated by returning a bad checksum.

import { describe, expect, it, vi } from "vitest";
import { tauriDeps, coverageAddedMs, driveSyncCycle, sidecarSpans, type DriveSyncDeps } from "./driveSync";
import type { AudioSyncSettings, DriveFile, SaviAppProperties, SyncFileKind, SyncManifest } from "@savi/ui";
import { DriveError } from "@savi/ui";
import { md5Hex } from "./driveChecksum";

const KINDS: SyncFileKind[] = ["audio", "sidecar", "subtitles", "recap"];

const subtitleTrack =
  "1\n00:00:00,000 --> 00:00:01,000\nFirst dialogue\n\n" +
  "2\n00:00:01,000 --> 00:00:02,000\nSecond dialogue\n";

function bytesFor(kind: SyncFileKind): Uint8Array {
  return new TextEncoder().encode(
    kind === "subtitles" ? subtitleTrack : `content-${kind}`,
  );
}

function md5(bytes: string | Uint8Array): string {
  return md5Hex(typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes);
}

function md5For(kind: SyncFileKind): string {
  return md5(bytesFor(kind));
}

function manifest(over: Partial<SyncManifest> = {}): SyncManifest {
  return {
    episodeId: "Show/Ep1",
    captureId: "netflix_81",
    lang: "ja",
    title: "Ep 1",
    capturing: false,
    lastTakeAtMs: 0,
    subtitlesFormat: "srt",
    files: KINDS.map((kind) => ({ kind, size: bytesFor(kind).byteLength, md5: md5For(kind) })),
    ...over,
  };
}

interface FakeDriveOptions {
  list?: DriveFile[];
  folderExists?: boolean;
  /** Force uploaded files to verify-fail. */
  corrupt?: boolean;
  /** Throw a rate-limit error from listSaviFiles. */
  rateLimitOnList?: boolean;
  /** Downloadable content by file id (merge-back path). */
  media?: Record<string, Uint8Array | string>;
}

class FakeDrive {
  created: Array<{ name: string; props: SaviAppProperties }> = [];
  updated: string[] = [];
  uploadMetadata: Array<{ id: string; props: SaviAppProperties }> = [];
  trashed: string[] = [];
  metadataUpdates: Array<{
    id: string;
    props?: Partial<SaviAppProperties>;
  }> = [];
  /** Every getMedia id, so a test can assert the big audio download was
   *  AVOIDED — the whole point of deciding from the sidecar first. */
  fetched: string[] = [];
  private readonly storedFiles = new Map<string, DriveFile>();
  private opts: FakeDriveOptions;
  constructor(opts: FakeDriveOptions = {}) {
    this.opts = opts;
  }
  async getMedia(fileId: string): Promise<Response> {
    this.fetched.push(fileId);
    const media = this.opts.media?.[fileId];
    if (media === undefined) return { ok: false, status: 404 } as unknown as Response;
    const bytes = typeof media === "string" ? new TextEncoder().encode(media) : media;
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => bytes.buffer,
      text: async () => new TextDecoder().decode(bytes),
    } as unknown as Response;
  }
  async updateMetadata(
    fileId: string,
    meta: { appProperties?: Partial<SaviAppProperties> },
  ): Promise<void> {
    this.metadataUpdates.push({ id: fileId, props: meta.appProperties });
  }
  async folderExists(): Promise<boolean> {
    return this.opts.folderExists ?? true;
  }
  async listSaviFiles(): Promise<DriveFile[]> {
    if (this.opts.rateLimitOnList) throw { rateLimited: true };
    return this.opts.list ?? [];
  }
  async getMetadata(fileId: string): Promise<DriveFile & { trashed: boolean }> {
    const file = this.storedFiles.get(fileId)
      ?? this.opts.list?.find((entry) => entry.id === fileId);
    if (!file) throw new DriveError(404, "File not found");
    return { ...file, trashed: this.trashed.includes(fileId) };
  }
  async ensureFolderPath(): Promise<string> {
    return "parent-folder";
  }
  private stored(body: Uint8Array | ArrayBuffer, id: string): DriveFile {
    const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
    return {
      id,
      name: id,
      size: bytes.byteLength,
      md5Checksum: this.opts.corrupt ? "corrupt" : md5(bytes),
    };
  }
  async resumableCreate(
    body: Uint8Array | ArrayBuffer,
    _mime: string,
    meta: { name: string; parents: string[]; appProperties: SaviAppProperties },
  ): Promise<DriveFile> {
    this.created.push({ name: meta.name, props: meta.appProperties });
    const stored = this.stored(body, `file-${meta.name}`);
    this.storedFiles.set(stored.id, { ...stored, appProperties: meta.appProperties });
    return stored;
  }
  async resumableUpdate(fileId: string, body: Uint8Array | ArrayBuffer, _mime: string, meta: { appProperties: SaviAppProperties }): Promise<DriveFile> {
    this.uploadMetadata.push({ id: fileId, props: meta.appProperties });
    this.updated.push(fileId);
    return this.stored(body, fileId);
  }
  async trashFile(fileId: string): Promise<void> {
    this.trashed.push(fileId);
  }
}

function res(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}
function bytesRes(bytes: Uint8Array): Response {
  // `text()` as well as `arrayBuffer()`: a real Response has both, and the
  // merge-back reads the local sidecar as text. A fake that only models the
  // method the code happened to call on the day it was written turns any new
  // caller into a mystery failure somewhere else entirely.
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => bytes.buffer,
    text: async () => new TextDecoder().decode(bytes),
  } as unknown as Response;
}

interface DaemonScript {
  episodes?: Array<{
    id: string;
    title: string | null;
    lang: string | null;
    lineCount: number;
    durationMs: number;
    show?: string | null;
    showId?: string | null;
    captureId?: string | null;
  }>;
  manifests?: Record<string, SyncManifest>;
  episodesAfterImport?: DaemonScript["episodes"];
  rebuilt?: boolean;
  changed?: boolean;
  duringUpload?: boolean;
  episodeRefreshFails?: boolean;
  manifestAfterImport?: SyncManifest;
  /** Response body for POST /takes/import (default success). */
  importResult?: unknown;
  /** Make POST /takes/import fail with a 500. */
  importFails?: boolean;
  /** Status for the DELETE ack (default 200). 409 = the daemon declined. */
  deleteStatus?: number;
  /** Real sidecar JSON for GET /sidecar. The merge-back reads it to decide
   *  whether the cloud copy covers anything local doesn't; without it the
   *  default `content-sidecar` bytes are unparseable, which (deliberately)
   *  falls back to importing. */
  localSidecarJson?: string;
  changedSubtitles?: string;
}

/** A scripted daemon fetch + a call ledger. */
function daemonFetch(script: DaemonScript) {
  const calls: Array<{ url: string; method: string }> = [];
  const importBodies: Array<Record<string, unknown>> = [];
  let listed = false;
  let reads = 0;
  const episodes = script.episodes ?? [{ id: "Show/Ep1", title: "Ep 1", lang: "ja", lineCount: 5, durationMs: 60000, captureId: "netflix_81" }];
  const fetchFn = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url.includes("/takes/import")) {
      importBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (script.importFails) return res({ error: "boom" }, false, 500);
      return res(script.importResult ?? { ok: true, alreadyImported: false });
    }
    if (url.endsWith("/v2/episodes")) {
      if (listed && script.rebuilt) {
        return res({ episodes: [
          { ...episodes[0], durationMs: script.changed ? 2571107 : 1000,
            lineCount: script.changed ? 710 : 1 },
        ] });
      }
      listed = true;
      if (importBodies.length && script.episodeRefreshFails) return res({}, false, 500);
      return res({ episodes: importBodies.length ? script.episodesAfterImport ?? episodes : episodes });
    }
    if (url.includes("/sync-manifest") && method === "GET") {
      if (script.changed && reads++ > 0) {
        return res(manifest({
          files: manifest().files.map((f) => ({ ...f, md5: "new" })),
        }));
      }
      const id = decodeURIComponent(url.split("/v2/episodes/")[1].split("/sync-manifest")[0]);
      return res((importBodies.length ? script.manifestAfterImport : undefined) ?? script.manifests?.[id] ?? manifest({ episodeId: id }));
    }
    // Byte fetches — check /recap/audio BEFORE /audio (recap ends with /audio).
    if (method === "GET") {
      if (url.endsWith("/recap/audio")) return bytesRes(bytesFor("recap"));
      if (url.endsWith("/audio")) return bytesRes(bytesFor("audio"));
      if (url.endsWith("/sidecar")) {
        return bytesRes(
          script.localSidecarJson === undefined
            ? bytesFor("sidecar")
            : new TextEncoder().encode(script.localSidecarJson),
        );
      }
      if (url.endsWith("/subtitles")) {
        return bytesRes(script.changedSubtitles === undefined
          ? bytesFor("subtitles")
          : new TextEncoder().encode(script.changedSubtitles));
      }
    }
    if (method === "DELETE") {
      if (script.duringUpload && url.endsWith("/sync-manifest")) {
        const sent = JSON.parse(String(init?.body));
        expect(sent.files).toEqual(manifest().files);
        return res({}, false, 409);
      }
      const st = script.deleteStatus ?? 200;
      return res(st === 200 ? { ok: true, deleted: [] } : { error: "declined" }, st === 200, st);
    }
    throw new Error(`unexpected daemon ${method} ${url}`);
  }) as unknown as typeof fetch;
  return { fetchFn, calls, importBodies };
}

const ENABLED: AudioSyncSettings = { enabled: true, vaultPath: "Savi", vaultFolderId: "vault-1" };

it("fits Japanese metadata into Drive's UTF-8 key-plus-value limit", async () => {
  const title = "長い日本語の番組タイトル🎧".repeat(10);
  const id = `番組/${title}`;
  const drive = new FakeDrive();
  const { fetchFn } = daemonFetch({
    episodes: [{ id, captureId: "netflix_81", title, show: title, lang: "ja", lineCount: 5, durationMs: 60000 }],
    manifests: { [id]: manifest({ episodeId: id, title }) },
  });
  const result = await driveSyncCycle(deps({ drive, fetchFn }));
  expect(result.uploaded).toBe(4);
  for (const file of drive.created) for (const [key, value] of Object.entries(file.props)) {
    expect(new TextEncoder().encode(key + value).length, key).toBeLessThanOrEqual(124);
    expect(value).not.toContain("\uFFFD");
  }
});

it("keeps failed recordings but continues past permanent Drive errors", async () => {
  const drive = new FakeDrive();
  vi.spyOn(drive, "resumableCreate").mockRejectedValueOnce(new DriveError(403, "Drive upload 403", "insufficientFilePermissions"));
  const episodes = ["Bad/Ep1", "Good/Ep1"].map(id => ({ id, captureId: "netflix_81", title: "Ep1", lang: "ja", lineCount: 5, durationMs: 60000 }));
  const { fetchFn, calls } = daemonFetch({ episodes });
  const result = await driveSyncCycle(deps({ drive, fetchFn }));
  expect(result.rateLimited).toBe(false);
  expect(result.failed).toBe(1);
  expect(result.uploaded).toBe(4);
  expect(result.note).toContain("insufficientFilePermissions");
  expect(calls.filter(c => c.method === "DELETE").map(c => c.url)).toEqual(["http://localhost:4670/v2/episodes/Good%2FEp1/sync-manifest"]);
});

function deps(over: Partial<DriveSyncDeps>): DriveSyncDeps {
  return {
    getDaemon: async () => ({ url: "http://localhost:4670", token: "lan-tok" }),
    drive: new FakeDrive(),
    settings: () => ENABLED,
    cloudToken: () => "jwt",
    fetchFn: daemonFetch({}).fetchFn,
    now: () => 1_000_000_000,
    ...over,
  };
}

describe("driveSyncCycle gates", () => {
  it("no-ops when signed out — never touches the daemon or Drive", async () => {
    const fetchFn = vi.fn(async () => res({})) as unknown as typeof fetch;
    const drive = new FakeDrive();
    const r = await driveSyncCycle(deps({ cloudToken: () => null, fetchFn, drive }));
    expect(r.uploaded).toBe(0);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(drive.created).toHaveLength(0);
  });

  it("no-ops when sync is disabled (same path as offline)", async () => {
    const fetchFn = vi.fn(async () => res({})) as unknown as typeof fetch;
    const r = await driveSyncCycle(
      deps({ settings: () => ({ enabled: false, vaultPath: "Savi", vaultFolderId: "v" }), fetchFn }),
    );
    expect(r.uploaded).toBe(0);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("stops with a note when the vault folder is trashed", async () => {
    const drive = new FakeDrive({ folderExists: false });
    const r = await driveSyncCycle(deps({ drive }));
    expect(r.uploaded).toBe(0);
    expect(r.note).toMatch(/trash/i);
    expect(drive.created).toHaveLength(0);
  });
});

describe("driveSyncCycle upload", () => {
  it("uploads every file (audio last), verifies, then deletes the local episode", async () => {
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
  });

  it("NEVER deletes on a checksum mismatch, and trashes the bad new file", async () => {
    const drive = new FakeDrive({ corrupt: true });
    const { fetchFn, calls } = daemonFetch({});
    const r = await driveSyncCycle(deps({ drive, fetchFn }));

    expect(r.deleted).toBe(0);
    expect(r.failed).toBe(1);
    expect(drive.trashed.length).toBeGreaterThan(0); // the corrupt upload was trashed
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("skips files already in Drive with a matching md5 but still deletes when complete", async () => {
    // All four already present + matching → nothing re-uploaded, episode deleted.
    const existing: DriveFile[] = KINDS.map((kind) => ({
      id: `remote-${kind}`,
      name: kind,
      size: bytesFor(kind).byteLength,
      md5Checksum: md5For(kind),
      createdTime: "2026-01-01T00:00:00Z",
      appProperties: { saviV: "1", saviType: kind, saviCaptureId: "netflix_81" },
    }));
    const drive = new FakeDrive({ list: existing });
    const { fetchFn, calls } = daemonFetch({});
    const r = await driveSyncCycle(deps({ drive, fetchFn }));

    expect(r.uploaded).toBe(0);
    expect(drive.created).toHaveLength(0);
    expect(r.deleted).toBe(1);
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  });

  function syncedFiles() {
    const existing: DriveFile[] = KINDS.map((kind) => ({
      id: `remote-${kind}`, name: kind, md5Checksum: md5For(kind),
      size: bytesFor(kind).byteLength,
      description: JSON.stringify({ saviCaptureId: "netflix_81", saviEpisodeId: "Show/Ep1" }),
      appProperties: {
        saviV: "1", saviType: kind, saviCaptureId: "netflix_81",
        saviTitle: "New title", saviLang: "en",
        saviDurationMs: "1000", saviLineCount: "1",
      },
    }));

    return existing;
  }

  it.each(["different", "unknown", "duplicate", "remote-only"] as const)(
    "keeps both copies when the remote subtitle track is %s",
    async (scenario) => {
      const list = syncedFiles();
      const remoteTrack = list.find((file) => file.id === "remote-subtitles")!;
      const competingTrack = md5(subtitleTrack.replace("dialogue", "captions"));
      if (scenario === "duplicate") {
        remoteTrack.createdTime = "2026-01-01T00:00:00Z";
        list.push({
          ...remoteTrack,
          id: "other-subtitles",
          md5Checksum: competingTrack,
          createdTime: "2026-02-01T00:00:00Z",
        });
      } else if (scenario === "unknown") {
        delete remoteTrack.md5Checksum;
      } else if (scenario === "different") {
        remoteTrack.md5Checksum = competingTrack;
      }
      const local = manifest();
      if (scenario === "remote-only") {
        local.files = local.files.filter((file) => file.kind !== "subtitles");
      }
      const drive = new FakeDrive({ list });
      const { fetchFn, calls } = daemonFetch({
        manifests: { [local.episodeId]: local },
      });

      const result = await driveSyncCycle(deps({ drive, fetchFn }));

      expect(drive.updated).toEqual([]);
      expect(drive.created).toEqual([]);
      expect(drive.metadataUpdates).toEqual([]);
      expect(drive.trashed).toEqual([]);
      expect(result.keptLocal).toBe(1);
      expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    },
  );

  it.each(["changed", "trashed", "missing", "retagged", "account"] as const)(
    "retains local subtitles when live verification sees %s before reclamation",
    async (scenario) => {
      const list = syncedFiles();
      const track = list.find((file) => file.id === "remote-subtitles")!;
      const drive = new FakeDrive({ list });
      let token = "first";
      let prepared = false;
      const metadata = vi.spyOn(drive, "getMetadata").mockImplementation(async () => {
        expect(prepared).toBe(true);
        if (scenario === "missing") throw new DriveError(404, "File not found");
        if (scenario === "account") token = "second";
        return {
          ...track,
          trashed: scenario === "trashed",
          md5Checksum: scenario === "changed" ? md5("changed") : track.md5Checksum,
          appProperties: {
            ...track.appProperties,
            saviCaptureId: scenario === "retagged" ? "other" : "netflix_81",
          },
        };
      });
      const { fetchFn, calls } = daemonFetch({});

      const result = await driveSyncCycle(deps({
        drive, fetchFn, cloudToken: () => token,
        beforeReclaim: async () => {
          prepared = true;
          return true;
        },
      }));

      expect(calls.some((call) => call.method === "DELETE")).toBe(false);
      expect(metadata).toHaveBeenCalledExactlyOnceWith(track.id);
      expect(result.keptLocal).toBe(1);
    },
  );

  it("waits for matching subtitle bytes before starting an upload", async () => {
    const drive = new FakeDrive({
      list: syncedFiles().filter((file) => file.id !== "remote-subtitles"),
    });
    const { fetchFn, calls } = daemonFetch({
      changedSubtitles: subtitleTrack.replace("First", "Furst"),
    });

    const result = await driveSyncCycle(deps({ drive, fetchFn }));

    expect(drive.created).toEqual([]);
    expect(drive.updated).toEqual([]);
    expect(drive.metadataUpdates).toEqual([]);
    expect(drive.trashed).toEqual([]);
    expect(result.waiting).toBe(1);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    const retry = await driveSyncCycle(deps({ drive }));
    expect(retry).toMatchObject({ uploaded: 1, deleted: 1, waiting: 0 });
    expect(drive.created.map((file) => file.name)).toEqual(["Ep1.srt"]);
    expect(drive.updated).toEqual([]);
  });

  it("rejects changed bytes before replacing an existing Drive file", async () => {
    const list = syncedFiles();
    list.find((file) => file.id === "remote-sidecar")!.md5Checksum = "old";
    const drive = new FakeDrive({ list });
    const { fetchFn, calls } = daemonFetch({ localSidecarJson: "changed-bytes!" });

    const result = await driveSyncCycle(deps({ drive, fetchFn }));

    expect(drive.updated).toEqual([]);
    expect(drive.trashed).toEqual([]);
    expect(result.waiting).toBe(1);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("defers a reclaimed episode path", async () => {
    const existing = syncedFiles();
    const drive = new FakeDrive({ list: existing });
    const { fetchFn, calls } = daemonFetch({
      episodes: [{
        id: "Show/Ep1", captureId: "other", title: null, lang: "ja",
        lineCount: 5, durationMs: 60000,
      }],
    });
    await driveSyncCycle(deps({ drive, fetchFn }));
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
      saviDurationMs: "60000", saviLineCount: "5",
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
        appProperties: { saviV: "1", saviType: "audio", saviCaptureId: "netflix_81" },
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
  it("skips an episode with an active capture (counts it as waiting)", async () => {
    const drive = new FakeDrive();
    const { fetchFn } = daemonFetch({ manifests: { "Show/Ep1": manifest({ capturing: true }) } });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(r.uploaded).toBe(0);
    expect(r.waiting).toBe(1);
    expect(drive.created).toHaveLength(0);
  });

  it("defers the verified-delete while the player has the episode open", async () => {
    // Reclaiming under an open player leaves it staring at daemon 404s
    // ("0 lines · 0:00", play errors). Uploads still run — only the
    // destructive step waits for the user to navigate away.
    const drive = new FakeDrive();
    const { fetchFn, calls } = daemonFetch({});
    const r = await driveSyncCycle(deps({ drive, fetchFn, openEpisodes: () => ["Show/Ep1"] }));
    expect(r.uploaded).toBe(4);
    expect(r.deleted).toBe(0);
    expect(r.keptLocal).toBe(1);
    expect(r.failed).toBe(0);
    expect(calls.find((c) => c.method === "DELETE")).toBeUndefined();
  });

  it("deletes as usual when the open episode is a different one", async () => {
    const drive = new FakeDrive();
    const { fetchFn } = daemonFetch({});
    const r = await driveSyncCycle(deps({ drive, fetchFn, openEpisodes: () => ["Other/Ep9"] }));
    expect(r.deleted).toBe(1);
    expect(r.keptLocal).toBe(0);
  });

  it("syncs a just-finished episode immediately — no quiescence window", async () => {
    // Merge-back made early sync safe: a re-capture pulls the cloud copy back
    // in, so waiting 10 minutes buys nothing anymore.
    const now = 1_000_000_000;
    const drive = new FakeDrive();
    const { fetchFn } = daemonFetch({ manifests: { "Show/Ep1": manifest({ lastTakeAtMs: now - 5_000 }) } });
    const r = await driveSyncCycle(deps({ drive, fetchFn, now: () => now }));
    expect(r.uploaded).toBe(4);
    expect(r.deleted).toBe(1);
    expect(r.waiting).toBe(0);
  });

  it("skips an episode missing audio or sidecar", async () => {
    const drive = new FakeDrive();
    const partial = manifest({ files: [{ kind: "sidecar", size: 1, md5: md5For("sidecar") }] });
    const { fetchFn } = daemonFetch({ manifests: { "Show/Ep1": partial } });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(r.uploaded).toBe(0);
  });
});

describe("driveSyncCycle merge-back", () => {
  /** A cloud copy (audio+sidecar) whose audio md5 differs from the local build. */
  const cloudFiles = (): DriveFile[] => [
    {
      id: "cloud-audio",
      name: "Ep1.m4a",
      md5Checksum: "cloud-md5",
      createdTime: "2026-07-20T00:00:00Z",
      appProperties: { saviV: "1", saviType: "audio", saviCaptureId: "netflix_81" },
    },
    {
      id: "cloud-sidecar",
      name: "Ep1.sidecar.json",
      md5Checksum: "cloud-sidecar-md5",
      createdTime: "2026-07-20T00:00:00Z",
      appProperties: { saviV: "1", saviType: "sidecar", saviCaptureId: "netflix_81" },
    },
  ];
  const media = { "cloud-audio": new TextEncoder().encode("cloud-bytes"), "cloud-sidecar": '{"spans":[]}' };

  it("imports the differing cloud copy as a take, then uploads the merged build", async () => {
    const drive = new FakeDrive({ list: cloudFiles(), media });
    const { fetchFn, calls, importBodies } = daemonFetch({});
    const r = await driveSyncCycle(deps({ drive, fetchFn }));

    // The import carried the cloud sidecar + audio and its md5 as the dedup key.
    expect(importBodies).toHaveLength(1);
    expect(importBodies[0]).toMatchObject({ sourceMd5: "cloud-md5", sidecarJson: '{"spans":[]}' });
    expect(importBodies[0].createdAtMs).toBe(Date.parse("2026-07-20T00:00:00Z"));
    expect(typeof importBodies[0].audioBase64).toBe("string");

    // Recheck the merged files after reading the summary, then acknowledge
    // the verified manifest after the in-place upload.
    const manifests = calls.filter((c) => c.url.endsWith("/sync-manifest"));
    expect(manifests.map((c) => c.method)).toEqual([
      "GET", "GET", "GET", "DELETE",
    ]);
    expect(drive.updated).toContain("cloud-audio");
    expect(r.deleted).toBe(1);

    // The import strictly precedes every upload byte-fetch.
    const importIdx = calls.findIndex((c) => c.url.includes("/takes/import"));
    const firstByteFetch = calls.findIndex((c) => c.method === "GET" && c.url.endsWith("/audio"));
    expect(importIdx).toBeGreaterThan(-1);
    expect(importIdx).toBeLessThan(firstByteFetch);
  });

  it("merges extra audio locally while preserving competing subtitle tracks", async () => {
    const cloudSidecar = '{"spans":[{"sourceStartMs":10000,"sourceEndMs":20000}]}';
    const localSidecar = '{"spans":[{"sourceStartMs":0,"sourceEndMs":5000}]}';
    const remoteTrack = subtitleTrack.replace("dialogue", "captions");
    const list = [...cloudFiles(), {
      id: "cloud-subtitles",
      name: "Ep1.srt",
      size: new TextEncoder().encode(remoteTrack).byteLength,
      md5Checksum: md5(remoteTrack),
      appProperties: {
        saviV: "1", saviType: "subtitles", saviCaptureId: "netflix_81",
      },
    } satisfies DriveFile];
    const drive = new FakeDrive({
      list,
      media: { ...media, "cloud-sidecar": cloudSidecar },
    });
    const { fetchFn, calls, importBodies } = daemonFetch({
      localSidecarJson: localSidecar,
    });

    const result = await driveSyncCycle(deps({ drive, fetchFn }));

    expect(importBodies).toHaveLength(1);
    expect(importBodies[0]).toMatchObject({
      sidecarJson: cloudSidecar, sourceMd5: "cloud-md5",
    });
    expect(drive.fetched).toEqual(["cloud-sidecar", "cloud-audio"]);
    expect(drive.created).toEqual([]);
    expect(drive.updated).toEqual([]);
    expect(drive.metadataUpdates).toEqual([]);
    expect(drive.trashed).toEqual([]);
    expect(result.keptLocal).toBe(1);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("publishes the merged duration and line count, not the short recapture summary", async () => {
    const drive = new FakeDrive({ list: cloudFiles(), media });
    const merged = { id: "Show/Ep1", captureId: "netflix_81", title: "Ep 1", lang: "ja", durationMs: 2571107, lineCount: 710 };
    const { fetchFn } = daemonFetch({ episodesAfterImport: [merged] });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(drive.uploadMetadata.find((f) => f.id === "cloud-audio")?.props).toMatchObject({
      saviDurationMs: "2571107", saviLineCount: "710",
    });
    expect(r.deleted).toBe(1);
  });

  it.each(["unavailable", "missing", "replaced", "invalid"] as const)(
    "retains local and cloud files if the merged summary is %s", async (failure) => {
      const drive = new FakeDrive({ list: cloudFiles(), media });
      const { fetchFn, calls } = daemonFetch({
        episodeRefreshFails: failure === "unavailable",
        episodesAfterImport: failure === "missing" ? [] : [{
          id: "Show/Ep1", captureId: failure === "replaced" ? "netflix_other" : "netflix_81",
          title: "Ep 1", lang: "ja", durationMs: failure === "invalid" ? -1 : 2571107, lineCount: 710,
        }],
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

  it("does not upload a different capture that reclaims the path during merge", async () => {
    const drive = new FakeDrive({ list: cloudFiles(), media });
    const { fetchFn, calls } = daemonFetch({ manifestAfterImport: manifest({ captureId: "netflix_other" }) });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(r.failed).toBe(1);
    expect(drive.created).toHaveLength(0);
    expect(drive.updated).toHaveLength(0);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("defers uploads if capture resumes while the cloud copy is merging", async () => {
    const drive = new FakeDrive({ list: cloudFiles(), media });
    const { fetchFn, calls } = daemonFetch({ manifestAfterImport: manifest({ capturing: true }) });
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
  const sidecarOf = (spans: ReturnType<typeof span>[]) => JSON.stringify({ spans });
  /** A manifest whose sidecar CONTENT is `json`, so the fake's
   *  upload verification still holds. */
  const manifestWithSidecar = (json: string): SyncManifest =>
    manifest({
      files: KINDS.map((kind) =>
        kind === "sidecar"
          ? { kind, size: new TextEncoder().encode(json).byteLength, md5: md5(json) }
          : { kind, size: bytesFor(kind).byteLength, md5: md5For(kind) },
      ),
    });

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
      list, media: { ...media, "cloud-sidecar": cloud },
    });
    const { fetchFn, importBodies, calls } = daemonFetch({
      episodes: [{
        id: "Show/Ep1", captureId: id, title: null, lang: "ja",
        lineCount: 5, durationMs: 60000,
      }],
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

  it("does NOT re-import our own stale upload as a duplicate take", async () => {
    // The regression: a differing audio md5 means "cloud ≠ local", which is
    // ALSO true the moment we capture another take — our own upload goes stale
    // instantly. Importing on md5 alone added a redundant take every cycle, and
    // it compounded: each import changed the deliverable, so the next cycle
    // differed again. Real episodes reached eight and ten takes.
    const local = sidecarOf([span(0, 1_122_000), span(2_023_000, 2_560_000)]);
    const cloud = sidecarOf([span(0, 1_122_000)]); // a subset — adds nothing
    const drive = new FakeDrive({ list: cloudFiles(), media: { ...media, "cloud-sidecar": cloud } });
    const { fetchFn, importBodies } = daemonFetch({
      rebuilt: true,
      localSidecarJson: local,
      manifests: { "Show/Ep1": manifestWithSidecar(local) },
    });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    const audio = drive.uploadMetadata.find((f) => f.id === "cloud-audio");
    expect(audio?.props.saviDurationMs).toBe("1000");
    expect(audio?.props.saviLineCount).toBe("1");

    expect(importBodies).toHaveLength(0);
    // Decided from the sidecar alone — the episode-sized audio was never pulled.
    expect(drive.fetched).toContain("cloud-sidecar");
    expect(drive.fetched).not.toContain("cloud-audio");
    // The richer local build still replaces the stale cloud copy.
    expect(drive.updated).toContain("cloud-audio");
    expect(r.deleted).toBe(1);
  });

  it("still imports when the cloud genuinely holds minutes we lack", async () => {
    const local = sidecarOf([span(0, 1_122_000)]);
    const cloud = sidecarOf([span(0, 1_122_000), span(2_023_000, 2_560_000)]);
    const drive = new FakeDrive({ list: cloudFiles(), media: { ...media, "cloud-sidecar": cloud } });
    const { fetchFn, importBodies } = daemonFetch({
      localSidecarJson: local,
      manifests: { "Show/Ep1": manifestWithSidecar(local) },
    });
    await driveSyncCycle(deps({ drive, fetchFn }));

    expect(importBodies).toHaveLength(1);
    expect(importBodies[0]).toMatchObject({ sourceMd5: "cloud-md5", sidecarJson: cloud });
    expect(drive.fetched).toContain("cloud-audio");
  });

  it("imports when the local sidecar can't be read, rather than guessing", async () => {
    // Unreadable local coverage must never silently drop cloud audio.
    const cloud = sidecarOf([span(0, 1_122_000)]);
    const drive = new FakeDrive({ list: cloudFiles(), media: { ...media, "cloud-sidecar": cloud } });
    const { fetchFn, importBodies } = daemonFetch({}); // /sidecar → non-JSON bytes
    await driveSyncCycle(deps({ drive, fetchFn }));
    expect(importBodies).toHaveLength(1);
  });

  it("skips the merge when the cloud has no sidecar to reconstruct from", async () => {
    // Audio-only cloud entry (mid-upload leftovers) → nothing to import;
    // normal update-in-place proceeds.
    const audioOnly = [cloudFiles()[0]];
    const drive = new FakeDrive({ list: audioOnly, media });
    const { fetchFn, importBodies } = daemonFetch({});
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(importBodies).toHaveLength(0);
    expect(drive.updated).toContain("cloud-audio");
    expect(r.deleted).toBe(1);
  });
});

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

  it("backfills show identity onto already-synced files without re-uploading", async () => {
    const existing: DriveFile[] = KINDS.map((kind) => ({
      id: `remote-${kind}`,
      name: kind,
      size: bytesFor(kind).byteLength,
      md5Checksum: md5For(kind),
      createdTime: "2026-01-01T00:00:00Z",
      // Uploaded before the show identity existed (or under the old name).
      appProperties: { saviV: "1", saviType: kind, saviCaptureId: "netflix_81" },
    }));
    const drive = new FakeDrive({ list: existing });
    const { fetchFn } = daemonFetch({ episodes: [showEpisode] });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));

    expect(r.uploaded).toBe(0);
    expect(drive.created).toHaveLength(0);
    const audioPatch = drive.metadataUpdates.find((u) => u.id === "remote-audio");
    expect(audioPatch?.props?.saviShowId).toBe("netflix:80209013");
    expect(audioPatch?.props?.saviShow).toBe("Go! Vive a tu Manera");
    expect(r.deleted).toBe(1);
  });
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

  it("is zero when the incoming spans add nothing — the duplicate-take case", () => {
    // Our own last upload: a subset of what we now hold locally.
    expect(coverageAddedMs([s(0, 1_000_000)], [s(0, 1_000_000), s(2_000_000, 2_500_000)])).toBe(0);
    expect(coverageAddedMs([s(100, 900)], [s(0, 1_000)])).toBe(0);
    expect(coverageAddedMs([], [s(0, 1_000)])).toBe(0);
  });

  it("counts only the part that is genuinely new", () => {
    expect(coverageAddedMs([s(0, 2_000)], [s(0, 1_000)])).toBe(1_000);
    // A hole in the middle of what we have.
    expect(coverageAddedMs([s(0, 3_000)], [s(0, 1_000), s(2_000, 3_000)])).toBe(1_000);
    // Disjoint before and after.
    expect(coverageAddedMs([s(0, 500), s(4_000, 4_500)], [s(1_000, 2_000)])).toBe(1_000);
  });

  it("treats an empty local library as all-new", () => {
    expect(coverageAddedMs([s(0, 1_000)], [])).toBe(1_000);
  });

  it("is not fooled by unsorted or overlapping input", () => {
    expect(coverageAddedMs([s(2_000, 3_000), s(0, 1_000)], [s(0, 3_000)])).toBe(0);
    expect(coverageAddedMs([s(0, 2_000), s(1_000, 3_000)], [s(0, 1_000)])).toBe(2_000);
  });
});

describe("sidecarSpans", () => {
  it("reads the spans a sidecar carries", () => {
    expect(sidecarSpans('{"spans":[{"sourceStartMs":10,"sourceEndMs":20}]}')).toEqual([
      { sourceStartMs: 10, sourceEndMs: 20 },
    ]);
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

  it("keeps every fitted property within Drive's 124-byte cap for the episode that broke sync", async () => {
    const { fitId, fitProp } = await import("./driveSync");
    for (const [key, fit] of [
      ["saviCaptureId", fitId],
      ["saviEpisodeId", fitId],
      ["saviTitle", fitProp],
      ["saviShow", fitProp],
      ["saviShowId", fitId],
    ] as const) {
      const value = fit(key, key === "saviCaptureId" ? `ingest:${JA_EPISODE}` : JA_EPISODE);
      expect(bytes(key) + bytes(value)).toBeLessThanOrEqual(124);
    }
  });

  it("passes short values through untouched — existing Latin stamps keep their identity", async () => {
    const { fitId, fitProp } = await import("./driveSync");
    expect(fitId("saviCaptureId", "ingest:Show/S01E01.srt")).toBe("ingest:Show/S01E01.srt");
    expect(fitProp("saviTitle", "Episode 9")).toBe("Episode 9");
  });

  it("keeps distinct long ids distinct — ids are JOIN KEYS, a shared prefix must not collide", async () => {
    const { fitId } = await import("./driveSync");
    const stem = "ながい".repeat(40); // 360 bytes of shared prefix
    const a = fitId("saviCaptureId", `${stem}A`);
    const b = fitId("saviCaptureId", `${stem}B`);
    expect(a).not.toBe(b);
    // Deterministic: the stamped value and every later lookup must agree.
    expect(fitId("saviCaptureId", `${stem}A`)).toBe(a);
    expect(a).toMatch(/~[0-9a-f]{8}$/);
  });

  it("carries full long identities losslessly outside fitted properties", async () => {
    const { identityDescription } = await import("./driveSync");
    const captureId = `capture:${"長".repeat(100)}`;
    const episodeId = `番組/${"話".repeat(100)}`;
    expect(JSON.parse(identityDescription(captureId, episodeId))).toEqual({
      saviCaptureId: captureId,
      saviEpisodeId: episodeId,
    });
  });

  it("never cuts a character in half", async () => {
    const { fitProp } = await import("./driveSync");
    const fitted = fitProp("saviTitle", "字".repeat(200));
    // A clean cut re-encodes losslessly; a split code point would produce
    // replacement characters and change the byte length.
    expect(new TextDecoder().decode(new TextEncoder().encode(fitted))).toBe(fitted);
    expect(bytes(fitted)).toBeLessThanOrEqual(124 - bytes("saviTitle"));
  });
});

describe("review preparation before Drive reclamation", () => {
 it.each([false, "failure"])("retains verified uploads while preparation is pending: %s", async outcome => {
  const {fetchFn,calls}=daemonFetch({});
  const result=await driveSyncCycle(deps({fetchFn,beforeReclaim:async()=>{if(outcome==="failure")throw new Error("offline");return false;}}));
  expect(result.uploaded).toBe(4);expect(result.keptLocal).toBe(1);expect(result.deleted).toBe(0);
  expect(calls.some(c=>c.method==="DELETE")).toBe(false);
  expect(result.note).toContain("vocabulary preparation");
 });
 it("retains a recording opened during vocabulary preparation", async () => {
  let open: string[] = [];
  const result = await driveSyncCycle(deps({
    openEpisodes: () => open,
    beforeReclaim: async (_, manifest) => {
      open = [manifest.episodeId];
      return true;
    },
  }));
  expect(result.deleted).toBe(0);
  expect(result.keptLocal).toBe(1);
 });
 it("binds cleanup after preparation to the verified revision", async () => {
  const script = { rebuilt: true, duringUpload: false };
  const { fetchFn, calls } = daemonFetch(script);
  const prepared = vi.fn(async () => {
    script.duringUpload = true;
    return true;
  });
  const result = await driveSyncCycle(deps({ fetchFn, beforeReclaim: prepared }));
  expect(prepared).toHaveBeenCalledWith(
    expect.objectContaining({ durationMs: 1000, lineCount: 1 }),
    expect.objectContaining({ files: manifest().files }),
    expect.anything(),
  );
  expect(calls.filter(c => c.method === "DELETE")).toEqual([{
    method: "DELETE",
    url: "http://localhost:4670/v2/episodes/Show%2FEp1/sync-manifest",
  }]);
  expect(result.keptLocal).toBe(1);
  expect(result.deleted).toBe(0);
 });
 it("reclaims after acknowledgment",async()=>{
  const result=await driveSyncCycle(deps({beforeReclaim:async()=>true}));
  expect(result.deleted).toBe(1);
 });
 it("retains files when account changes during preparation",async()=>{
  let token="first";
  const result=await driveSyncCycle(deps({cloudToken:()=>token,beforeReclaim:async()=>{token="second";return true;}}));
  expect(result.deleted).toBe(0);expect(result.keptLocal).toBe(1);
 });
});

const account = vi.hoisted(() => ({
  token: "first",
  prepare: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: account.fetch }));
vi.mock("@savi/ui", async (original) => ({
  ...await original<typeof import("@savi/ui")>(),
  api: { get token() { return account.token; } },
  prepareEpisodeVocabulary: account.prepare,
}));

describe("account-bound reclamation", () => {
  it("stops before upload if the account changes during folder lookup", async () => {
    const drive = new FakeDrive();
    let token = "first";
    vi.spyOn(drive, "ensureFolderPath").mockImplementation(async () => {
      await Promise.resolve();
      token = "second";
      return "old-folder";
    });
    const beforeReclaim = vi.fn();
    const result = await driveSyncCycle(deps({ drive, cloudToken: () => token, beforeReclaim }));
    expect(drive.created).toHaveLength(0);
    expect(beforeReclaim).not.toHaveBeenCalled();
    expect(result.deleted).toBe(0);
  });

  it.each(["account", "manifest", "stable"])(
    "checks the %s snapshot after reading the preparation sidecar",
    async change => {
      account.token = "first";
      account.prepare.mockClear().mockResolvedValue(true);
      account.fetch.mockReset().mockResolvedValueOnce({
        ok: true,
        json: async () => {
          await Promise.resolve();
          if (change === "account") account.token = "second";
          return { lines: [{ text: "synthetic" }] };
        },
      }).mockResolvedValueOnce(res(manifest(change === "manifest" ? { files: [] } : {})));
      const { beforeReclaim, cloudToken } = tauriDeps();
      const result = await driveSyncCycle(deps({ beforeReclaim, cloudToken }));
      expect(account.prepare).toHaveBeenCalledTimes(change === "stable" ? 1 : 0);
      expect(result.deleted).toBe(change === "stable" ? 1 : 0);
    },
  );
});
