import { expect, vi } from "vitest";
import type { DriveSyncDeps } from "./driveSync";
import type {
  AudioSyncSettings,
  DriveFile,
  SaviAppProperties,
  SyncFileKind,
  SyncManifest,
} from "@savi/ui";

const KINDS: SyncFileKind[] = ["audio", "sidecar", "subtitles", "recap"];

function bytesFor(kind: SyncFileKind): Uint8Array {
  return new TextEncoder().encode(`content-${kind}`);
}
function md5For(kind: SyncFileKind): string {
  return `content-${kind}`;
}

const sha256For: Record<SyncFileKind, string> = {
  audio: "da6a5775e1ada612db290b40fdedb29ff498a381f6167a4b775004f0cd21d01e",
  sidecar: "a1b326100ad069ea54432fd5481ba710916d7c5d9684645eb9bace879abb740d",
  subtitles: "d5d5813b7b465b21ae2a6f0c19e23db38a59d3e193d29576c06210fd58edb9a0",
  recap: "8742ec965829dd070c0a28685580d76c26058b5f2ac9ad8213c33a7e4348e3ce",
};

function manifest(over: Partial<SyncManifest> = {}): SyncManifest {
  return {
    episodeId: "Show/Ep1",
    captureId: "netflix_81",
    driveSyncEligible: true,
    syncVersion: "verified-snapshot",
    lang: "ja",
    title: "Ep 1",
    capturing: false,
    lastTakeAtMs: 0,
    subtitlesFormat: "srt",
    files: KINDS.map((kind) => ({
      kind,
      size: bytesFor(kind).byteLength,
      md5: md5For(kind),
      sha256: sha256For[kind],
    })),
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
    description?: string;
  }> = [];
  /** Every getMedia id, so a test can assert the big audio download was
   *  AVOIDED — the whole point of deciding from the sidecar first. */
  fetched: string[] = [];
  private opts: FakeDriveOptions;
  constructor(opts: FakeDriveOptions = {}) {
    this.opts = opts;
  }
  async getMedia(fileId: string): Promise<Response> {
    this.fetched.push(fileId);
    const media = this.opts.media?.[fileId];
    if (media === undefined)
      return { ok: false, status: 404 } as unknown as Response;
    const bytes =
      typeof media === "string" ? new TextEncoder().encode(media) : media;
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => bytes.buffer,
      text: async () => new TextDecoder().decode(bytes),
    } as unknown as Response;
  }
  async updateMetadata(
    fileId: string,
    meta: { appProperties?: Partial<SaviAppProperties>; description?: string },
  ): Promise<void> {
    this.metadataUpdates.push({
      id: fileId,
      props: meta.appProperties,
      ...("description" in meta ? { description: meta.description } : {}),
    });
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
      md5Checksum: this.opts.corrupt
        ? "corrupt"
        : new TextDecoder().decode(bytes),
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
  async resumableUpdate(
    fileId: string,
    body: Uint8Array | ArrayBuffer,
    _mime: string,
    meta: { appProperties: SaviAppProperties },
  ): Promise<DriveFile> {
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
}

/** A scripted daemon fetch + a call ledger. */
function daemonFetch(script: DaemonScript) {
  const calls: Array<{ url: string; method: string }> = [];
  const importBodies: Array<Record<string, unknown>> = [];
  let listed = false;
  let reads = 0;
  const episodes = script.episodes ?? [
    {
      id: "Show/Ep1",
      captureId: "netflix_81",
      title: "Ep 1",
      lang: "ja",
      lineCount: 5,
      durationMs: 60000,
    },
  ];
  const fetchFn = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url.includes("/takes/import")) {
      importBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      if (script.importFails) return res({ error: "boom" }, false, 500);
      return res(script.importResult ?? { ok: true, alreadyImported: false });
    }
    if (url.endsWith("/v2/episodes")) {
      if (listed && script.rebuilt) {
        return res({
          episodes: [
            {
              ...episodes[0],
              durationMs: script.changed ? 2571107 : 1000,
              lineCount: script.changed ? 710 : 1,
            },
          ],
        });
      }
      listed = true;
      if (importBodies.length && script.episodeRefreshFails)
        return res({}, false, 500);
      return res({
        episodes: importBodies.length
          ? (script.episodesAfterImport ?? episodes)
          : episodes,
      });
    }
    if (url.includes("/sync-manifest") && method === "GET") {
      if (script.changed && reads++ > 0) {
        return res(
          manifest({
            files: manifest().files.map((f) => ({ ...f, md5: "new" })),
          }),
        );
      }
      const id = decodeURIComponent(
        url.split("/v2/episodes/")[1].split("/sync-manifest")[0],
      );
      return res(
        (importBodies.length ? script.manifestAfterImport : undefined) ??
          script.manifests?.[id] ??
          manifest({
            episodeId: id,
            captureId: episodes.find((ep) => ep.id === id)?.captureId ?? null,
          }),
      );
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
      if (url.endsWith("/subtitles")) return bytesRes(bytesFor("subtitles"));
    }
    if (method === "DELETE") {
      if (!url.endsWith("/sync-manifest"))
        throw new Error("unexpected legacy DELETE");
      if (script.duringUpload) {
        const sent = JSON.parse(String(init?.body));
        expect(sent).toEqual({
          syncVersion: "verified-snapshot",
          captureId: "netflix_81",
          files: manifest().files,
        });
        return res({}, false, 409);
      }
      const st = script.deleteStatus ?? 200;
      return res(
        st === 200 ? { ok: true, deleted: [] } : { error: "declined" },
        st === 200,
        st,
      );
    }
    throw new Error(`unexpected daemon ${method} ${url}`);
  }) as unknown as typeof fetch;
  return { fetchFn, calls, importBodies };
}

const ENABLED: AudioSyncSettings = {
  enabled: true,
  vaultPath: "Savi",
  vaultFolderId: "vault-1",
};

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

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
}));

export {
  FakeDrive,
  daemonFetch,
  manifest,
  deps,
  res,
  bytesRes,
  bytesFor,
  KINDS,
  md5For,
  sha256For,
};
