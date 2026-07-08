// driveSyncCycle tests over a fake Drive + scripted daemon fetch.
//
// Trick: the fake Drive echoes md5 = the uploaded byte content (decoded), and
// the daemon returns bytes `content-<kind>` with manifest md5 `content-<kind>`.
// So a correct upload verifies automatically; a mismatch is forced by flipping
// the fake to return "corrupt".

import { describe, expect, it, vi } from "vitest";
import { driveSyncCycle, type DriveSyncDeps } from "./driveSync";
import type { AudioSyncSettings, DriveFile, SaviAppProperties, SyncFileKind, SyncManifest } from "@savi/ui";

const KINDS: SyncFileKind[] = ["audio", "sidecar", "subtitles", "recap"];

function bytesFor(kind: SyncFileKind): Uint8Array {
  return new TextEncoder().encode(`content-${kind}`);
}
function md5For(kind: SyncFileKind): string {
  return `content-${kind}`;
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
}

class FakeDrive {
  created: Array<{ name: string; props: SaviAppProperties }> = [];
  updated: string[] = [];
  trashed: string[] = [];
  private opts: FakeDriveOptions;
  constructor(opts: FakeDriveOptions = {}) {
    this.opts = opts;
  }
  async folderExists(): Promise<boolean> {
    return this.opts.folderExists ?? true;
  }
  async listSaviFiles(): Promise<DriveFile[]> {
    if (this.opts.rateLimitOnList) throw { rateLimited: true };
    return this.opts.list ?? [];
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
      md5Checksum: this.opts.corrupt ? "corrupt" : new TextDecoder().decode(bytes),
    };
  }
  async resumableCreate(
    body: Uint8Array | ArrayBuffer,
    _mime: string,
    meta: { name: string; parents: string[]; appProperties: SaviAppProperties },
  ): Promise<DriveFile> {
    this.created.push({ name: meta.name, props: meta.appProperties });
    return this.stored(body, `file-${meta.name}`);
  }
  async resumableUpdate(fileId: string, body: Uint8Array | ArrayBuffer): Promise<DriveFile> {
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
  return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer } as unknown as Response;
}

interface DaemonScript {
  episodes?: Array<{ id: string; title: string | null; lang: string | null; lineCount: number; durationMs: number }>;
  manifests?: Record<string, SyncManifest>;
}

/** A scripted daemon fetch + a call ledger. */
function daemonFetch(script: DaemonScript) {
  const calls: Array<{ url: string; method: string }> = [];
  const episodes = script.episodes ?? [{ id: "Show/Ep1", title: "Ep 1", lang: "ja", lineCount: 5, durationMs: 60000 }];
  const fetchFn = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url.endsWith("/v2/episodes")) return res({ episodes });
    if (url.includes("/sync-manifest")) {
      const id = decodeURIComponent(url.split("/v2/episodes/")[1].split("/sync-manifest")[0]);
      return res(script.manifests?.[id] ?? manifest({ episodeId: id }));
    }
    // Byte fetches — check /recap/audio BEFORE /audio (recap ends with /audio).
    if (method === "GET") {
      if (url.endsWith("/recap/audio")) return bytesRes(bytesFor("recap"));
      if (url.endsWith("/audio")) return bytesRes(bytesFor("audio"));
      if (url.endsWith("/sidecar")) return bytesRes(bytesFor("sidecar"));
      if (url.endsWith("/subtitles")) return bytesRes(bytesFor("subtitles"));
    }
    if (method === "DELETE") return res({ ok: true, deleted: [] });
    throw new Error(`unexpected daemon ${method} ${url}`);
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

const ENABLED: AudioSyncSettings = { enabled: true, vaultPath: "Savi", vaultFolderId: "vault-1" };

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

  it("skips an episode within the quiescence window (counts it as waiting)", async () => {
    const now = 1_000_000_000;
    const drive = new FakeDrive();
    const { fetchFn } = daemonFetch({ manifests: { "Show/Ep1": manifest({ lastTakeAtMs: now - 60_000 }) } });
    const r = await driveSyncCycle(deps({ drive, fetchFn, now: () => now }));
    expect(r.uploaded).toBe(0);
    expect(r.waiting).toBe(1);
  });

  it("skips an episode missing audio or sidecar", async () => {
    const drive = new FakeDrive();
    const partial = manifest({ files: [{ kind: "sidecar", size: 1, md5: md5For("sidecar") }] });
    const { fetchFn } = daemonFetch({ manifests: { "Show/Ep1": partial } });
    const r = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(r.uploaded).toBe(0);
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
