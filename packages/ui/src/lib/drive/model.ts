import type { SyncFileKind } from "../types";

export const DRIVE_API = "https://www.googleapis.com/drive/v3";
export const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3";
export const FOLDER_MIME = "application/vnd.google-apps.folder";
/**
 * Bump if the appProperties schema changes; the library query anchors on it.
 */
export const SAVI_SCHEMA = "1";
/** Refresh the token this far before its stated expiry, so it never lapses
 *  mid-upload. */
export const TOKEN_SLACK_MS = 60_000;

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

/** Raw, opt-in shares have no library version or episode identity. */
export interface InboxProperties {
  soakInbox: string;
  inboxKey: string;
}

/** One Savi file as returned by the library listing. */
export interface DriveFile {
  id: string;
  name: string;
  /** Larger Drive metadata field used for lossless Savi identity. */
  description?: string;
  size?: number;
  md5Checksum?: string;
  appProperties?: Partial<SaviAppProperties & InboxProperties>;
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
