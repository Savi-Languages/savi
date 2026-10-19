// Per-episode playback position memory, so a page reload (or close, or
// backgrounding the PWA) resumes where you left off instead of jumping to 0.
//
// Positions live in localStorage under one key per episode. The store and the
// "where should I start?" decision are split so the decision is pure and
// unit-testable (vitest runs in node, no DOM).

const KEY_PREFIX = "savi.pos:";

/** Below this, a position isn't worth remembering — you'd barely have started. */
export const MIN_RESUME_MS = 3000;

/** Within this of the end, treat the episode as finished and start fresh
 *  rather than resuming two seconds before the credits. */
export const END_GUARD_MS = 3000;
const CHECKPOINT_INTERVAL_MS = 5000;

/** The total shown to the user must honor every trustworthy duration signal.
 * Catalog metadata can lag a rebuilt capture, while the transcript and live
 * playback clock can already prove that the recording extends farther. */
export function playbackDisplayDurationMs(...candidates: number[]): number {
  return candidates.reduce(
    (maximum, candidate) => Number.isFinite(candidate) && candidate > maximum
      ? candidate
      : maximum,
    0,
  );
}

/**
 * Whether a periodic checkpoint should be written now. Positions below the
 * resume threshold deliberately do not consume the throttle window: on fast
 * playback Android can otherwise reach several media seconds before the next
 * eligible save, then lose that progress if the process is stopped.
 */
export function playbackCheckpointDue(
  positionMs: number,
  nowMs: number,
  lastSavedAtMs: number,
): boolean {
  return Number.isFinite(positionMs) &&
    positionMs >= MIN_RESUME_MS &&
    Number.isFinite(nowMs) &&
    nowMs - lastSavedAtMs > CHECKPOINT_INTERVAL_MS;
}

/** A retained native service can report an older position before React reads
 * and applies the local resume point. Do not let that state arm a write which
 * can replace the newer saved checkpoint. */
export function nativeCheckpointMayStart(
  restoreEvaluated: boolean,
  nativeAdvancedAway: boolean,
  restoredTargetMs: number | null,
  readyState: number,
): boolean {
  return restoreEvaluated &&
    !nativeAdvancedAway &&
    restoredTargetMs === null &&
    readyState >= 1;
}

export interface PositionStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): PositionStore | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Some WebKit privacy modes throw on localStorage access.
  }
  return null;
}

/** Remembers the last playback offset (ms) for each episode id. */
export class PlaybackPositions {
  private readonly storage: PositionStore | null;

  // Pass `null` to disable persistence; omit to use localStorage.
  constructor(storage?: PositionStore | null, private readonly account?: () => string | null) {
    this.storage = storage === undefined ? defaultStorage() : storage;
  }

  private key(episodeId: string, accountId?: string): string {
    const owner = accountId ?? (this.account ? this.account() ?? "signed-out" : null);
    return KEY_PREFIX + (owner === null ? "" : encodeURIComponent(owner) + ":") + episodeId;
  }

  /** Persist a position. Positions below {@link MIN_RESUME_MS} clear any stored
   *  value instead (you've effectively restarted the episode). */
  save(episodeId: string, positionMs: number, accountId?: string): void {
    if (!this.storage || (!accountId && this.account && !this.account())) return;
    if (!Number.isFinite(positionMs) || positionMs < MIN_RESUME_MS) {
      this.clear(episodeId, accountId);
      return;
    }
    try {
      this.storage.setItem(this.key(episodeId, accountId), String(Math.round(positionMs)));
    } catch {
      // storage full / private mode — losing a resume point is non-fatal
    }
  }

  /** Stored position in ms, or null if none worth restoring. */
  load(episodeId: string, accountId?: string): number | null {
    if (!this.storage || (!accountId && this.account && !this.account())) return null;
    try {
      const raw = this.storage.getItem(this.key(episodeId, accountId));
      if (raw === null) return null;
      const ms = Number(raw);
      return Number.isFinite(ms) && ms >= MIN_RESUME_MS ? ms : null;
    } catch {
      return null;
    }
  }

  /** Legacy values have no owner. Show recovery only for an explicitly opened
   * episode; never silently attach a previous user's listening to a new user. */
  legacyPosition(episodeId: string): number | null {
    if (!this.storage || !this.account?.()) return null;
    try {
      const raw = this.storage.getItem(KEY_PREFIX + episodeId);
      const ms = raw === null ? NaN : Number(raw);
      return Number.isFinite(ms) && ms >= MIN_RESUME_MS ? ms : null;
    } catch { return null; }
  }

  recoverLegacy(episodeId: string, expectedAccount: string): number | null {
    if (!expectedAccount || this.account?.() !== expectedAccount)
      throw Error("Account changed. Reopen this episode before recovering its position.");
    const legacy = this.legacyPosition(episodeId);
    if (legacy === null || !this.storage) return null;
    // Remove only after durable write; quota failures leave the original intact.
    this.storage.setItem(this.key(episodeId), String(legacy));
    this.storage.removeItem(KEY_PREFIX + episodeId);
    return legacy;
  }

  clear(episodeId: string, accountId?: string): void {
    if (!this.storage || (!accountId && this.account && !this.account())) return;
    try {
      this.storage.removeItem(this.key(episodeId, accountId));
    } catch {
      // ignore
    }
  }
}

/**
 * Where playback should start given a saved position and the episode's known
 * duration. Returns 0 (start fresh) when there's nothing worth resuming, or
 * the saved spot is within {@link END_GUARD_MS} of the end, or it lands past
 * the end entirely — the latter happens when a takes-dashboard rebuild
 * shortened the condensed episode under a stale saved position. Pure.
 */
export function resumePositionMs(savedMs: number | null, durationMs: number): number {
  if (savedMs === null || !Number.isFinite(savedMs) || savedMs < MIN_RESUME_MS) {
    return 0;
  }
  if (Number.isFinite(durationMs) && durationMs > 0 && savedMs >= durationMs - END_GUARD_MS) {
    return 0;
  }
  return savedMs;
}

/** Prefer Android's durable native checkpoint when one exists. A native zero
 * is meaningful: it is a restart/completion tombstone and must not revive an
 * older WebView checkpoint. */
export function resolveResumePositionMs(
  nativeMs: number | null,
  webMs: number | null,
  durationMs: number,
): number {
  return resumePositionMs(nativeMs === null ? webMs : nativeMs, durationMs);
}
