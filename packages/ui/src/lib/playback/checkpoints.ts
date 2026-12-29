/** Rows written before 0.76.12, or with no account set: no known owner. */
export const KEY_PREFIX = "savi.pos:";

/** A cloud answer that arrives late is still followed while the listener is
 *  within this of where playback started — a quick Play during a slow read
 *  is not a choice of position; listening on past it is. */
export const LATE_ANSWER_WINDOW_MS = 10_000;

export interface PositionStore {
  readonly length?: number;
  key?(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** One resume point. `positionMs: 0` is the "finished / start fresh"
 *  tombstone: it has to be a row, not an absence, so a finish on one device
 *  beats an older mid-episode position on another. */
export interface StoredPosition {
  positionMs: number;
  durationMs: number | null;
  updatedAtMs: number;
  /** Local rows only, never sent: saved while a cloud answer was still
   *  undecided. Such a row hasn't beaten anything yet, so a reopen re-runs
   *  the follow decision with it instead of ranking it by its fresh clock. */
  provisional?: Provisional;
}

/** What an undecided save was measured against. */
export interface Provisional {
  /** Where playback started (shifted by automatic skips). */
  anchorMs: number;
  /** `updatedAtMs` of the decided row it was built on — the time a cloud
   *  answer has to beat to be followed. */
  baseUpdatedAtMs: number;
}

/** The cloud half, addressed by the HASHED key. `ApiClient` satisfies it via
 *  a thin adapter (instances.ts); tests pass a fake. */
export interface RemotePositions {
  /** The stored row, or null when there is none. Rejects on failure. */
  get(keyHash: string): Promise<StoredPosition | null>;
  /** `keepalive` asks the transport to let the request outlive the page —
   *  the pagehide/freeze flush is exactly when the page is going away. */
  put(
    keyHash: string,
    row: StoredPosition,
    opts: { keepalive: boolean },
  ): Promise<unknown>;
}

export interface SaveOptions {
  /** Write to the cloud now, ignoring the throttle. */
  flush?: boolean;
  /** The page may be going away — see {@link RemotePositions.put}. Also
   *  skips the read hold: a page about to be discarded can't wait for it. */
  keepalive?: boolean;
  /** When the position was actually OBSERVED (epoch ms), if that was earlier
   *  than now — e.g. flushing the last good position of a player that errored
   *  minutes ago. LWW must rank the write by when it was true, or it would
   *  beat a newer position another device has saved since. */
  observedAtMs?: number;
  /** Keep this write on the device. */
  localOnly?: boolean;
  /** The player sets this while a cloud answer is still undecided: the write
   *  stays on the device (a position sent then would race the very answer it
   *  may be about to follow) and is marked so it can't outrank that answer. */
  provisional?: Provisional;
}

/** Parse a stored value. Accepts the pre-0.76.4 format (a bare number of ms,
 *  keyed by the episode's display id) as a position with no known write time,
 *  so any timestamped position — local or cloud — supersedes it. */
export function parseStored(raw: string | null): StoredPosition | null {
  if (raw === null) return null;
  const bare = Number(raw);
  if (raw.trim() !== "" && Number.isFinite(bare)) {
    return bare >= 0
      ? { positionMs: bare, durationMs: null, updatedAtMs: 0 }
      : null;
  }
  try {
    const v = JSON.parse(raw) as Partial<StoredPosition> | null;
    if (
      v &&
      typeof v.positionMs === "number" &&
      Number.isFinite(v.positionMs) &&
      v.positionMs >= 0 &&
      typeof v.updatedAtMs === "number" &&
      Number.isFinite(v.updatedAtMs)
    ) {
      const p = v.provisional;
      return {
        positionMs: v.positionMs,
        durationMs:
          typeof v.durationMs === "number" && Number.isFinite(v.durationMs)
            ? v.durationMs
            : null,
        updatedAtMs: v.updatedAtMs,
        ...(p &&
        Number.isFinite(p.anchorMs) &&
        Number.isFinite(p.baseUpdatedAtMs)
          ? {
              provisional: {
                anchorMs: p.anchorMs,
                baseUpdatedAtMs: p.baseUpdatedAtMs,
              },
            }
          : {}),
      };
    }
  } catch {
    // corrupt value — treat as absent
  }
  return null;
}

/** The newer of two positions (ties → `a`, the local copy). Pure. */
export function newerPosition(
  a: StoredPosition | null,
  b: StoredPosition | null,
): StoredPosition | null {
  if (!a) return b;
  if (!b) return a;
  return b.updatedAtMs > a.updatedAtMs ? b : a;
}

/** The time a cloud answer must beat to be followed over `local`: for a
 *  provisional row, the decided row it was built on; 0 when there is none
 *  (finite, so it survives JSON in a stored provisional row). Pure. */
export function decidedUpdatedAtMs(local: StoredPosition | null): number {
  return local?.provisional?.baseUpdatedAtMs ?? local?.updatedAtMs ?? 0;
}

/** Whether a cloud answer moves the playhead: it is newer than the decided
 *  base, and the listener is still within {@link LATE_ANSWER_WINDOW_MS} of
 *  where playback started. Pure. */
export function followsCloud(
  cloud: StoredPosition | null | undefined,
  baseUpdatedAtMs: number,
  positionMs: number,
  anchorMs: number,
): cloud is StoredPosition {
  if (!cloud) return false;
  if (Math.abs(positionMs - anchorMs) > LATE_ANSWER_WINDOW_MS) return false;
  return cloud.updatedAtMs > baseUpdatedAtMs;
}

/** Where to start when both copies are known. A decided local row is ranked
 *  by its clock ({@link newerPosition}); a provisional one gets the decision
 *  its mount never made. Pure. */
export function openingPosition(
  local: StoredPosition | null,
  cloud: StoredPosition | null | undefined,
): StoredPosition | null {
  if (!cloud) return local;
  if (!local?.provisional) return newerPosition(local, cloud);
  return followsCloud(
    cloud,
    local.provisional.baseUpdatedAtMs,
    local.positionMs,
    local.provisional.anchorMs,
  )
    ? cloud
    : local;
}

/** The unscoped keys an episode's row may sit under, newest format first. */
export function legacyKeysOf(episodeKey: string, legacyId?: string): string[] {
  const keys = [KEY_PREFIX + episodeKey];
  if (legacyId !== undefined && legacyId !== episodeKey)
    keys.push(KEY_PREFIX + legacyId);
  return keys;
}
