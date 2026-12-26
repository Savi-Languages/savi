// DriveClient — a thin wrapper over the Google Drive v3 REST API for audio
// sync. Audio/subtitle bytes go client → the user's OWN Drive directly (never
// through savi's cloud). The short-lived access token is minted by the cloud
// broker (`mintToken`) and held ONLY in memory here — never localStorage /
// IndexedDB / a URL (see the token-leak audit in the plan).
//
// `fetchFn` is injectable: the web host uses the browser's fetch (Drive v3
// supports CORS); the desktop host injects the Tauri HTTP-plugin fetch so the
// call is made Rust-side against the googleapis.com allowlist.

import type { AudioSyncSettings, SyncFileKind } from "./types";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";
/** Bump if the appProperties schema changes; the library query anchors on it. */
export const SAVI_SCHEMA = "1";
/** Refresh the token this far before its stated expiry, so it never lapses
 *  mid-upload. */
const TOKEN_SLACK_MS = 60_000;

export interface MintedToken {
  accessToken: string;
  expiresAtMs: number;
}

/** Identity + display metadata stamped on every uploaded file (Drive
 *  appProperties; ≤124 bytes per key+value). See the plan's Drive spec. */
export interface SaviAppProperties {
  saviV: string;
  saviType: SyncFileKind | "reading-audio";
  /** The DURABLE episode identity Drive files are keyed on (capture id, or
   *  `ingest:<id>` for storeless legacy episodes). */
  saviCaptureId: string;
  saviEpisodeId: string;
  saviLang: string;
  saviTitle?: string;
  /** subtitles only. */
  saviFmt?: string;
  /** audio only. */
  saviDurationMs?: string;
  saviLineCount?: string;
  /** audio only: the show's verbatim display name + STABLE platform id, so
   *  Drive-sourced rows group with their show even after a display-language
   *  rename. Backfilled onto older uploads by the sync loop. */
  saviShow?: string;
  saviShowId?: string;
}

/** One Savi file as returned by the library listing. */
export interface DriveFile {
  id: string;
  name: string;
  /** Larger Drive metadata field used for lossless Savi identity. */
  description?: string;
  size?: number;
  md5Checksum?: string;
  appProperties?: Partial<SaviAppProperties>;
  createdTime?: string;
  modifiedTime?: string;
  /** Direct Drive parent ids. Included so fitted legacy episode ids can be
   * repaired from the folder/file layout that originally created them. */
  parents?: string[];
  /** Resolved direct-parent display name for legacy identity recovery. */
  parentName?: string;
}

/** 403 reasons that genuinely mean "slow down and retry". Everything else a
 *  403 can carry (propertyLengthLimitExceeded, insufficient scopes, …) is a
 *  PERMANENT rejection — backing off on those loops the same failure forever
 *  in silence, which is how Drive sync spent Aug 8 → 27 uploading nothing. */
const RATE_LIMIT_REASONS = new Set([
  "userRateLimitExceeded",
  "rateLimitExceeded",
  "dailyLimitExceeded",
  "sharingRateLimitExceeded",
]);

export class DriveError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** Google's machine reason (`error.errors[0].reason`), when the response
     *  body was readable; null when only the status is known. */
    public readonly reason: string | null | undefined = undefined,
  ) {
    super(reason ? `${message} (${reason})` : message);
    this.name = "DriveError";
  }
  /** The Drive access token was rejected — the caller should re-mint. */
  get unauthorized(): boolean {
    return this.status === 401;
  }
  /** Google rate limit — back off. 429 always; a 403 only when Google's
   *  reason SAYS throttling. A 403 with an unreadable body stays classified
   *  as throttling (the conservative old behavior) — but a 403 with a known
   *  non-throttling reason must fail fast and visibly instead. */
  get rateLimited(): boolean {
    if (this.status === 429) return true;
    if (this.status !== 403) return false;
    return this.reason === null || (typeof this.reason === "string" && RATE_LIMIT_REASONS.has(this.reason));
  }

  /** Build an error that carries Google's `reason` string — a bare status is
   *  ambiguous in the worst way (403 covers both "slow down" and "never"),
   *  and the loop treats those very differently. Body read is best-effort. */
  static async fromResponse(res: Response, label: string): Promise<DriveError> {
    let reason: string | null = null;
    try {
      const body = (await res.json()) as {
        error?: { message?: string; errors?: Array<{ reason?: string }> };
      };
      const code = body.error?.errors?.find((e) => e.reason)?.reason;
      // Keep a bounded machine code, never Google's free-text message, which
      // may contain private recording titles or filenames.
      reason = typeof code === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(code) ? code : null;
    } catch {
      // Non-JSON body (HTML error page) — the status alone will have to do.
    }
    return new DriveError(
      res.status,
      `${label} ${res.status}${reason ? ` (${reason})` : ""}`,
      reason,
    );
  }
}

export interface DriveClientOptions {
  /** Mint a fresh access token from the cloud broker (`api.getDriveToken`). */
  mintToken: () => Promise<MintedToken>;
  /** Injected transport (browser fetch on web, Tauri fetch on desktop). */
  fetchFn?: typeof fetch;
}

/** Escape a value for a Drive `q` string literal (single-quote delimited). */
export function escapeQueryValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/** Split a user vault path into clean segments (drops empty / dot segments so
 *  "  Learning / Savi " → ["Learning","Savi"]). */
export function vaultSegments(path: string): string[] {
  return path
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== "." && s !== "..");
}

export class DriveClient {
  private readonly mintToken: () => Promise<MintedToken>;
  private fetchFn: typeof fetch;
  /** In-memory only — never persisted. */
  private cached: MintedToken | null = null;
  private generation = 0;

  constructor(options: DriveClientOptions) {
    this.mintToken = options.mintToken;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  }

  setFetchFn(fn: typeof fetch): void {
    this.fetchFn = fn;
  }

  /** Drop the cached token (on sign-out / disconnect). */
  clearToken(): void {
    this.generation++;
    this.cached = null;
  }

  /** A valid access token, minting (or re-minting near expiry) as needed. */
  async accessToken(now: number = Date.now()): Promise<string> {
    if (this.cached && this.cached.expiresAtMs - TOKEN_SLACK_MS > now) {
      return this.cached.accessToken;
    }
    const generation = this.generation;
    const minted = await this.mintToken();
    if (generation !== this.generation) throw new Error("Account changed while connecting Drive");
    this.cached = minted;
    return minted.accessToken;
  }

  private requireAccount(generation: number): void {
    if (this.generation !== generation) throw new Error("Account changed during Drive sync");
  }

  private async authHeader(): Promise<Record<string, string>> {
    return { authorization: `Bearer ${await this.accessToken()}` };
  }

  /** One Drive request with a single auto-remint-on-401 retry. */
  private async driveFetch(url: string, init: RequestInit, retryOn401 = true): Promise<Response> {
    const generation = this.generation;
    const headers = { ...(init.headers as Record<string, string>), ...(await this.authHeader()) };
    this.requireAccount(generation);
    const res = await this.fetchFn(url, { ...init, headers });
    this.requireAccount(generation);
    if (res.status === 401 && retryOn401) {
      this.cached = null; // force a re-mint, then retry once
      return this.driveFetch(url, init, false);
    }
    return res;
  }

  private async json<T>(url: string, init: RequestInit): Promise<T> {
    const res = await this.driveFetch(url, init);
    if (!res.ok) throw await DriveError.fromResponse(res, `Drive ${init.method ?? "GET"}`);
    return (await res.json()) as T;
  }

  // ── Folder path ──────────────────────────────────────────────────────────

  /** Find-or-create each segment of `path`, returning the leaf folder id.
   *  `startParent` defaults to Drive root (used to create the vault); pass a
   *  folder id to create the per-episode `<lang>/<show>` subfolders under the
   *  vault. Under the `drive.file` scope the app only sees folders it created,
   *  so a same-named pre-existing folder is invisible and a fresh one is made
   *  (documented caveat). Idempotent: re-running returns the same ids. */
  async ensureFolderPath(path: string, startParent = "root"): Promise<string> {
    const generation = this.generation;
    let parent = startParent;
    for (const segment of vaultSegments(path)) {
      this.requireAccount(generation);
      parent = await this.findOrCreateFolder(segment, parent);
    }
    return parent;
  }

  private async findOrCreateFolder(name: string, parentId: string): Promise<string> {
    const q =
      `name = '${escapeQueryValue(name)}' and mimeType = '${FOLDER_MIME}' ` +
      `and '${escapeQueryValue(parentId)}' in parents and trashed = false`;
    const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`;
    const generation = this.generation;
    const found = await this.json<{ files: { id: string }[] }>(url, { method: "GET" });
    this.requireAccount(generation);
    if (found.files.length > 0) return found.files[0].id;

    const created = await this.json<{ id: string }>(`${DRIVE_API}/files?fields=id`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
    });
    return created.id;
  }

  // ── Library listing ──────────────────────────────────────────────────────

  /** Every Savi file in the user's Drive, in ONE flat query (no folder walk).
   *  Pages through all results. */
  async listSaviFiles(): Promise<DriveFile[]> {
    const q =
      `appProperties has { key='saviV' and value='${SAVI_SCHEMA}' } and trashed = false`;
    const fields = "nextPageToken,files(id,name,description,size,md5Checksum,appProperties,createdTime,modifiedTime,parents)";
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({ q, fields, pageSize: "100", spaces: "drive" });
      if (pageToken) params.set("pageToken", pageToken);
      const page = await this.json<{ files?: DriveFile[]; nextPageToken?: string }>(
        `${DRIVE_API}/files?${params.toString()}`,
        { method: "GET" },
      );
      for (const f of page.files ?? []) {
        files.push({ ...f, size: f.size !== undefined ? Number(f.size) : undefined });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    const legacyParentIds = new Set(
      files
        .filter(
          (file) =>
            !file.description &&
            file.appProperties?.saviEpisodeId?.includes("~") &&
            file.appProperties.saviEpisodeId.includes("/"),
        )
        .flatMap((file) => file.parents?.slice(0, 1) ?? []),
    );
    const parentNames = new Map<string, string>();
    await Promise.all(
      [...legacyParentIds].map(async (id) => {
        const folder = await this.json<{ name?: string }>(
          `${DRIVE_API}/files/${encodeURIComponent(id)}?fields=name`,
          { method: "GET" },
        );
        if (folder.name) parentNames.set(id, folder.name);
      }),
    );
    return files.map((file) => ({
      ...file,
      parentName: file.parents?.[0] ? parentNames.get(file.parents[0]) : undefined,
    }));
  }

  // ── Upload (resumable) ─────────────────────────────────────────────────────

  /** Create a new file: initiate a resumable session, then PUT the bytes.
   *  Returns the created file's id + md5 for verification. */
  async resumableCreate(
    body: Uint8Array | ArrayBuffer,
    mimeType: string,
    metadata: { name: string; parents: string[]; appProperties: SaviAppProperties; description?: string },
  ): Promise<DriveFile> {
    const generation = this.generation;
    const session = await this.startResumable(
      `${DRIVE_UPLOAD}/files?uploadType=resumable&fields=id,md5Checksum,size`,
      "POST",
      metadata,
    );
    this.requireAccount(generation);
    return this.uploadBytes(session, body, mimeType);
  }

  /** Replace an existing file's content (same id) and refresh its metadata. */
  async resumableUpdate(
    fileId: string,
    body: Uint8Array | ArrayBuffer,
    mimeType: string,
    metadata: { appProperties: SaviAppProperties; description?: string },
  ): Promise<DriveFile> {
    const generation = this.generation;
    const session = await this.startResumable(
      `${DRIVE_UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=resumable&fields=id,md5Checksum,size`,
      "PATCH",
      metadata,
    );
    this.requireAccount(generation);
    return this.uploadBytes(session, body, mimeType);
  }

  private async startResumable(url: string, method: string, metadata: unknown): Promise<string> {
    const res = await this.driveFetch(url, {
      method,
      headers: { "content-type": "application/json; charset=UTF-8" },
      body: JSON.stringify(metadata),
    });
    if (!res.ok) throw await DriveError.fromResponse(res, "Drive resumable init");
    const location = res.headers.get("location");
    if (!location) throw new DriveError(res.status, "Drive resumable init returned no session URL");
    return location;
  }

  private async uploadBytes(
    sessionUrl: string,
    body: Uint8Array | ArrayBuffer,
    mimeType: string,
  ): Promise<DriveFile> {
    // The session URL already carries auth; a bearer is harmless but omitted.
    const res = await this.fetchFn(sessionUrl, {
      method: "PUT",
      headers: { "content-type": mimeType },
      body: body as BodyInit,
    });
    if (!res.ok) throw await DriveError.fromResponse(res, "Drive upload");
    const meta = (await res.json()) as DriveFile;
    return { ...meta, size: meta.size !== undefined ? Number(meta.size) : undefined };
  }

  // ── Playback + housekeeping ────────────────────────────────────────────────

  async getMetadata(fileId: string): Promise<DriveFile & { trashed?: boolean }> {
    const generation = this.generation;
    const fields = "id,name,size,md5Checksum,appProperties,modifiedTime,trashed";
    const file = await this.json<
      Omit<DriveFile, "size"> & { trashed?: boolean; size?: number | string }
    >(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=${fields}`,
      { method: "GET", cache: "no-store" },
    );
    this.requireAccount(generation);
    return { ...file, size: file.size !== undefined ? Number(file.size) : undefined };
  }

  /** Range-aware media fetch for streaming playback. Returns the raw Response
   *  (200 or 206) so the caller (service worker) can pass it through. */
  async getMedia(fileId: string, range?: string | null): Promise<Response> {
    const init: RequestInit = { method: "GET" };
    if (range) init.headers = { range };
    return this.driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`, init);
  }

  /** Move a file to the trash (best-effort duplicate cleanup). */
  /** PATCH a file's metadata in place (no content upload) — used to backfill
   *  appProperties (e.g. show identity) onto files uploaded before those
   *  properties existed, and to refresh them after a show rename. */
  async updateMetadata(
    fileId: string,
    metadata: {
      appProperties?: Partial<SaviAppProperties>;
      description?: string;
    },
  ): Promise<void> {
    const res = await this.driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(metadata),
    });
    if (!res.ok) throw await DriveError.fromResponse(res, "Drive metadata update");
  }

  async trashFile(fileId: string): Promise<void> {
    const res = await this.driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    });
    if (!res.ok) throw await DriveError.fromResponse(res, "Drive trash");
  }

  /** Is the vault folder still present (not trashed)? A trashed vault hides the
   *  whole library on other devices, so the sync loop surfaces it. */
  async folderExists(folderId: string): Promise<boolean> {
    const res = await this.driveFetch(
      `${DRIVE_API}/files/${encodeURIComponent(folderId)}?fields=trashed`,
      { method: "GET" },
    );
    if (res.status === 404) return false;
    if (!res.ok) throw await DriveError.fromResponse(res, "Drive folder check");
    const meta = (await res.json()) as { trashed?: boolean };
    return meta.trashed !== true;
  }
}

/** The default (disabled) audioSync setting new users start from. */
export const DEFAULT_AUDIO_SYNC: AudioSyncSettings = {
  enabled: false,
  vaultPath: "Savi",
  vaultFolderId: null,
};
