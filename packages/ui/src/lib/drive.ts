// DriveClient — a thin wrapper over the Google Drive v3 REST API for audio
// sync. Audio/subtitle bytes go client → the user's OWN Drive directly (never
// through savi's cloud). The short-lived access token is minted by the cloud
// broker (`mintToken`) and held ONLY in memory here — never localStorage /
// IndexedDB / a URL (see the token-leak audit in the plan).
//
// `fetchFn` is injectable: the web host uses the browser's fetch (Drive v3
// supports CORS); the desktop host injects the Tauri HTTP-plugin fetch so the
// call is made Rust-side against the googleapis.com allowlist.

import { fitId } from "./driveProperties";
import type { AudioSyncSettings, SyncFileKind } from "./types";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";
/**
 * Bump if the appProperties schema changes; the library query anchors on it.
 */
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
    public readonly reason: string | null = null,
  ) {
    super(message);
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
    return this.reason === null || RATE_LIMIT_REASONS.has(this.reason);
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
      reason =
        typeof code === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(code)
          ? code
          : null;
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

/** A session start whose Location header the upload fetch could not read. */
class SessionUnreadable extends Error {}

export class DriveClient {
  private readonly mintToken: () => Promise<MintedToken>;
  private fetchFn: typeof fetch;
  /** Used for the two upload requests when set; see `setUploadFetchFn`. */
  private uploadFetchFn: typeof fetch | null = null;
  /** In-memory only — never persisted. */
  private cached: MintedToken | null = null;
  private generation = 0;
  private pendingToken: Promise<string> | null = null;

  private checkGeneration(start: number): void {
    if (start !== this.generation) throw new Error("Drive session changed.");
  }

  constructor(options: DriveClientOptions) {
    this.mintToken = options.mintToken;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  }

  /** Keep a sync's credentials and requests tied to its session. */
  forSession(assertCurrent: () => void): DriveClient {
    const guard =
      (fetchFn: typeof fetch): typeof fetch =>
      (input, init) => {
        assertCurrent();
        return fetchFn(input, init);
      };
    const scoped = new DriveClient({
      mintToken: async () => {
        assertCurrent();
        const minted = await this.mintToken();
        assertCurrent();
        return minted;
      },
      fetchFn: guard(this.fetchFn),
    });
    if (this.uploadFetchFn) scoped.setUploadFetchFn(guard(this.uploadFetchFn));
    return scoped;
  }

  setFetchFn(fn: typeof fetch): void {
    this.fetchFn = fn;
  }

  /** A fetch for uploads only: the session start and the PUT of the bytes.
   *
   *  Desktop routes Drive through the Tauri HTTP plugin, which sends a
   *  request body to Rust as a JSON array of numbers, one per byte — a
   *  50 MB episode became a ~200 MB string each way, and the webview froze
   *  at 1.8 GB while it was built. Uploads are the one place bodies are
   *  that large, so desktop sends them through the webview's own fetch.
   *  Google answers CORS for the webview's origin. If this fetch cannot
   *  start a session (a network/CORS error, or a session URL it cannot
   *  read), the upload falls back to `fetchFn` whole. */
  setUploadFetchFn(fn: typeof fetch | null): void {
    this.uploadFetchFn = fn;
  }

  /** Drop the cached token (on sign-out / disconnect). */
  clearToken(): void {
    this.generation++;
    this.cached = null;
    this.pendingToken = null;
  }

  /** A valid access token, minting (or re-minting near expiry) as needed. */
  async accessToken(now: number = Date.now()): Promise<string> {
    if (this.cached && this.cached.expiresAtMs - TOKEN_SLACK_MS > now) {
      return this.cached.accessToken;
    }
    const start = this.generation;
    this.pendingToken ??= this.mintToken()
      .then((token) => {
        this.checkGeneration(start);
        this.cached = token;
        return token.accessToken;
      })
      .finally(() => {
        if (start === this.generation) this.pendingToken = null;
      });
    return this.pendingToken;
  }

  /** A 401 invalidates the token, while the account stays signed in. */
  renewAccessToken(rejectedToken?: string): Promise<string> {
    if (!rejectedToken || this.cached?.accessToken === rejectedToken)
      this.cached = null;
    return this.accessToken();
  }

  /** One Drive request with a single auto-remint-on-401 retry. */
  private async driveFetch(
    url: string,
    init: RequestInit,
    retryOn401 = true,
    fetchFn: typeof fetch = this.fetchFn,
  ): Promise<Response> {
    const start = this.generation;
    const token = await this.accessToken();
    const headers = {
      ...(init.headers as Record<string, string>),
      authorization: `Bearer ${token}`,
    };
    this.checkGeneration(start);
    const res = await fetchFn(url, { ...init, headers });
    this.checkGeneration(start);
    if (res.status === 401 && retryOn401) {
      await this.renewAccessToken(token);
      this.checkGeneration(start);
      return this.driveFetch(url, init, false, fetchFn);
    }
    return res;
  }

  private async json<T>(url: string, init: RequestInit): Promise<T> {
    const res = await this.driveFetch(url, init);
    if (!res.ok)
      throw await DriveError.fromResponse(res, `Drive ${init.method ?? "GET"}`);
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
    const start = this.generation;
    let parent = startParent;
    for (const segment of vaultSegments(path)) {
      parent = await this.findOrCreateFolder(segment, parent);
      this.checkGeneration(start);
    }
    return parent;
  }

  private async findFolder(name: string, parentId: string) {
    const q =
      `name = '${escapeQueryValue(name)}' and mimeType = '${FOLDER_MIME}' ` +
      `and '${escapeQueryValue(parentId)}' in parents and trashed = false`;
    const query = encodeURIComponent(q);
    const url =
      `${DRIVE_API}/files?q=${query}` +
      "&fields=files(id,capabilities(canAddChildren))&pageSize=1";
    const found = await this.json<{
      files: { id: string; capabilities?: { canAddChildren?: boolean } }[];
    }>(url, {
      method: "GET",
    });
    return found.files[0];
  }

  // A preview must never create folders. Missing also includes folders
  // outside Soak's Drive scope, so do not claim the path is unused.
  async checkFolderPath(
    path: string,
  ): Promise<"available" | "missing" | "readonly" | "unknown"> {
    const start = this.generation;
    const segments = vaultSegments(path);
    if (!segments.length) throw Error("Enter a folder name.");
    let parent = "root";
    let writable: boolean | undefined;
    for (const segment of segments) {
      const folder = await this.findFolder(segment, parent);
      this.checkGeneration(start);
      if (!folder) return writable === false ? "readonly" : "missing";
      parent = folder.id;
      writable = folder.capabilities?.canAddChildren;
    }
    return writable === undefined
      ? "unknown"
      : writable
        ? "available"
        : "readonly";
  }

  private async findOrCreateFolder(
    name: string,
    parentId: string,
  ): Promise<string> {
    const start = this.generation;
    const found = await this.findFolder(name, parentId);
    this.checkGeneration(start);
    if (found) return found.id;
    const created = await this.json<{ id: string }>(
      `${DRIVE_API}/files?fields=id`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          mimeType: FOLDER_MIME,
          parents: [parentId],
        }),
      },
    );
    return created.id;
  }

  // ── Library listing ──────────────────────────────────────────────────────

  /** Every Savi file in the user's Drive, in ONE flat query (no folder walk).
   *  Pages through all results. */
  async listSaviFiles(): Promise<DriveFile[]> {
    return this.listWhere(
      `appProperties has { key='saviV' and value='${SAVI_SCHEMA}' } ` +
        `and trashed = false`,
    );
  }

  /** One page of recording metadata. Resolve playback and accompanying
   * subtitles only after a recording is selected. */
  async recentRecordingAudio(lang: string, limit: number, after?: string) {
    const params = new URLSearchParams({
      q:
        `appProperties has { key='saviV' and value='${SAVI_SCHEMA}' } and ` +
        "appProperties has { key='saviType' and value='audio' } and " +
        `appProperties has { key='saviLang' and ` +
        `value='${escapeQueryValue(lang)}' } and trashed = false`,
      fields:
        "nextPageToken,files(id,name,description,appProperties," +
        "createdTime,parents)",
      pageSize: String(Math.min(24, Math.max(1, limit))),
      orderBy: "createdTime desc",
      spaces: "drive",
    });
    if (after) params.set("pageToken", after);
    return this.json<{ files?: DriveFile[]; nextPageToken?: string }>(
      `${DRIVE_API}/files?${params}`,
      { method: "GET" },
    );
  }

  /** Only the selected series. Older sidecars lack show properties, so
   * include its folder and explicitly resolve any missing companions. */
  async listShowFiles(
    key: string,
    label: string,
    folders: string[],
    captures: string[],
  ): Promise<DriveFile[]> {
    const prop = (name: string, value: string) =>
      `appProperties has { key='${name}' and ` +
      `value='${escapeQueryValue(value)}' }`;
    const query = (filters: string[]) =>
      this.listWhere(
        prop("saviV", SAVI_SCHEMA) +
          " and trashed = false and (" +
          filters.join(" or ") +
          ")",
      );
    const files = await query([
      prop("saviShowId", fitId("saviShowId", key)),
      prop("saviShow", label),
      ...folders
        .slice(0, 6)
        .map((id) => `'${escapeQueryValue(id)}' in parents`),
    ]);
    const missing = new Set(captures);
    for (const { appProperties: p } of files)
      if (p?.saviCaptureId && p.saviType === "audio")
        missing.add(p.saviCaptureId);
    for (const { appProperties: p } of files)
      if (p?.saviCaptureId && p.saviType === "sidecar")
        missing.delete(p.saviCaptureId);
    const ids = [...missing];
    for (let i = 0; i < ids.length; i += 8)
      files.push(
        ...(await query(
          ids.slice(i, i + 8).map((id) => prop("saviCaptureId", id)),
        )),
      );
    return files;
  }

  /** One episode's files — everything sharing its durable identity. What a
   *  restored episode link needs, instead of the whole library. */
  async listCaptureFiles(captureId: string): Promise<DriveFile[]> {
    // Drive query strings escape `\` and `'` with a backslash.
    const value = captureId.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    return this.listWhere(
      `appProperties has { key='saviV' and value='${SAVI_SCHEMA}' } and ` +
        `appProperties has { key='saviCaptureId' and value='${value}' } and ` +
        `trashed = false`,
    );
  }

  /** Reviews can originate in the player (display path) or the extension
   * (platform ID). Query only the stamps that can identify that episode. */
  async listReviewEpisodeFiles(
    episodeId: string,
    captureId?: string,
  ): Promise<DriveFile[]> {
    const stamp = (key: string, value: string) => {
      const fitted = escapeQueryValue(fitId(key, value));
      return `appProperties has { key='${key}' and value='${fitted}' }`;
    };
    const capture = episodeId.replace(/[^a-zA-Z0-9._-]+/g, "_");
    const ids = [
      stamp("saviEpisodeId", episodeId),
      stamp("saviCaptureId", episodeId),
    ];
    if (capture !== episodeId) ids.push(stamp("saviCaptureId", capture));
    if (captureId && captureId !== episodeId && captureId !== capture)
      ids.push(stamp("saviCaptureId", captureId));
    return this.listWhere(
      `appProperties has { key='saviV' and value='${SAVI_SCHEMA}' } and (` +
        ids.join(" or ") +
        ") and trashed = false",
    );
  }

  /** One file's metadata by id (the same fields a listing returns, plus
   *  whether it is trashed). */
  async getFileMeta(
    fileId: string,
  ): Promise<DriveFile & { trashed?: boolean }> {
    const fields =
      "id,name,description,size,md5Checksum,appProperties," +
      "createdTime,modifiedTime,parents,trashed";
    const file = await this.json<
      DriveFile & { trashed?: boolean; size?: number | string }
    >(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}` +
        `?fields=${encodeURIComponent(fields)}`,
      { method: "GET" },
    );
    return {
      ...file,
      size: file.size !== undefined ? Number(file.size) : undefined,
    };
  }

  private async listWhere(q: string): Promise<DriveFile[]> {
    const fields =
      "nextPageToken,files(id,name,description,size,md5Checksum," +
      "appProperties,createdTime,modifiedTime,parents)";
    const start = this.generation;
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      // 1000 is the most files.list returns per page. Each episode is several
      // files (audio, sidecar, subtitles, recap), and every page is one more
      // sequential round trip before the library — and a restored show/episode
      // URL — resolves.
      const params = new URLSearchParams({
        q,
        fields,
        pageSize: "1000",
        spaces: "drive",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const page = await this.json<{
        files?: DriveFile[];
        nextPageToken?: string;
      }>(`${DRIVE_API}/files?${params.toString()}`, { method: "GET" });
      this.checkGeneration(start);
      for (const f of page.files ?? []) {
        files.push({
          ...f,
          size: f.size !== undefined ? Number(f.size) : undefined,
        });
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
      parentName: file.parents?.[0]
        ? parentNames.get(file.parents[0])
        : undefined,
    }));
  }

  // ── Upload (resumable) ─────────────────────────────────────────────────────

  /** Create a new file: initiate a resumable session, then PUT the bytes.
   *  Returns the created file's id + md5 for verification. */
  async resumableCreate(
    body: Uint8Array | ArrayBuffer,
    mimeType: string,
    metadata: {
      name: string;
      parents: string[];
      appProperties: SaviAppProperties;
      description?: string;
    },
    checkPermission?: () => void,
  ): Promise<DriveFile> {
    return this.upload(
      `${DRIVE_UPLOAD}/files?uploadType=resumable&fields=id,md5Checksum,size`,
      "POST",
      metadata,
      body,
      mimeType,
      checkPermission,
    );
  }

  /** Replace an existing file's content (same id) and refresh its metadata. */
  async resumableUpdate(
    fileId: string,
    body: Uint8Array | ArrayBuffer,
    mimeType: string,
    metadata: { appProperties: SaviAppProperties; description?: string },
  ): Promise<DriveFile> {
    return this.upload(
      `${DRIVE_UPLOAD}/files/${encodeURIComponent(fileId)}` +
        "?uploadType=resumable&fields=id,md5Checksum,size",
      "PATCH",
      metadata,
      body,
      mimeType,
    );
  }

  /** Start a session and PUT the bytes, on the upload fetch when set.
   *
   *  The fallback is decided at the START, before a byte is sent: a session
   *  the upload fetch could not open or read leaves nothing behind on Drive,
   *  so redoing the whole upload on `fetchFn` is safe. Once a session is open
   *  the PUT stays on the same fetch — a failure there is a real failure, and
   *  retrying it elsewhere could create the file twice. */
  private async upload(
    url: string,
    method: string,
    metadata: unknown,
    body: Uint8Array | ArrayBuffer,
    mimeType: string,
    checkPermission?: () => void,
  ): Promise<DriveFile> {
    const start = this.generation;
    checkPermission?.();
    const fast = this.uploadFetchFn;
    if (fast) {
      let session: string | null = null;
      try {
        session = await this.startResumable(url, method, metadata, fast);
      } catch (e) {
        if (!(e instanceof TypeError) && !(e instanceof SessionUnreadable))
          throw e;
      }
      this.checkGeneration(start);
      checkPermission?.();
      if (session !== null)
        return this.uploadBytes(session, body, mimeType, fast);
    }
    const session = await this.startResumable(
      url,
      method,
      metadata,
      this.fetchFn,
    );
    this.checkGeneration(start);
    checkPermission?.();
    return this.uploadBytes(session, body, mimeType, this.fetchFn);
  }

  private async startResumable(
    url: string,
    method: string,
    metadata: unknown,
    fetchFn: typeof fetch,
  ): Promise<string> {
    const res = await this.driveFetch(
      url,
      {
        method,
        headers: { "content-type": "application/json; charset=UTF-8" },
        body: JSON.stringify(metadata),
      },
      true,
      fetchFn,
    );
    if (!res.ok)
      throw await DriveError.fromResponse(res, "Drive resumable init");
    const location = res.headers.get("location");
    if (!location) {
      // On the webview's own fetch, a 200 with no readable Location is CORS
      // hiding the header: the session exists, the caller just cannot see it.
      if (fetchFn !== this.fetchFn) throw new SessionUnreadable();
      throw new DriveError(
        res.status,
        "Drive resumable init returned no session URL",
      );
    }
    return location;
  }

  private async uploadBytes(
    sessionUrl: string,
    body: Uint8Array | ArrayBuffer,
    mimeType: string,
    fetchFn: typeof fetch,
  ): Promise<DriveFile> {
    // The session URL already carries auth; a bearer is harmless but omitted.
    const res = await fetchFn(sessionUrl, {
      method: "PUT",
      headers: { "content-type": mimeType },
      body: body as BodyInit,
    });
    if (!res.ok) throw await DriveError.fromResponse(res, "Drive upload");
    const meta = (await res.json()) as DriveFile;
    return {
      ...meta,
      size: meta.size !== undefined ? Number(meta.size) : undefined,
    };
  }

  // ── Playback + housekeeping ────────────────────────────────────────────────

  /** Range-aware media fetch for streaming playback. Returns the raw Response
   *  (200 or 206) so the caller (service worker) can pass it through. */
  async getMetadata(fileId: string): Promise<DriveFile> {
    return this.json<DriveFile>(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}` +
        `?fields=id,name,size,md5Checksum,appProperties,modifiedTime`,
      { method: "GET" },
    );
  }

  async getMedia(
    fileId: string,
    range?: string | null,
    signal?: AbortSignal,
  ): Promise<Response> {
    const init: RequestInit = { method: "GET", signal };
    if (range) init.headers = { range };
    return this.driveFetch(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`,
      init,
    );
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
    const res = await this.driveFetch(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(metadata),
      },
    );
    if (!res.ok)
      throw await DriveError.fromResponse(res, "Drive metadata update");
  }

  async trashFile(fileId: string): Promise<void> {
    const res = await this.driveFetch(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ trashed: true }),
      },
    );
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
