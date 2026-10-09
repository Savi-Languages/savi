// Per-episode playback position memory, so a page reload (or close, or
// backgrounding the PWA, or Chrome discarding the tab) resumes where you left
// off instead of jumping to 0 — and, since 0.76.4, so the phone resumes where
// the desktop stopped and vice versa.
//
// Two tiers, local first (capture never blocks on network — the same posture
// as the event outbox):
//   1. localStorage, one key per episode, written on every save. Survives an
//      abnormal end (tab discarded, app killed, offline) on THIS device.
//   2. The cloud (`/v2/playback-positions`, last-write-wins on `updatedAtMs`),
//      written on a throttle and on every "flush" moment (pause, hide, freeze,
//      close). A failed write is dropped: the local copy still resumes this
//      device and the next write supersedes it.
// On open, `resolve` takes whichever of the two is NEWER.
//
// Keyed by the episode's durable identity (`episodeKey` in driveLibrary), so a
// daemon episode and its Drive copy share one resume point. The store and the
// "where should I start?" decision are split so the decision is pure and
// unit-testable (vitest runs in node, no DOM).

const KEY_PREFIX = "savi.pos:";

/** Below this, a position isn't worth remembering — you'd barely have started. */
export const MIN_RESUME_MS = 3000;

/** Within this of the end, treat the episode as finished and start fresh
 *  rather than resuming two seconds before the credits. */
export const END_GUARD_MS = 3000;

/** At most one cloud write per episode per this interval while playing. Flush
 *  moments (pause, hide, freeze, close, finish) bypass it. */
export const REMOTE_INTERVAL_MS = 30_000;

/** How long `resolve` waits for the cloud before settling for the local copy.
 *  Opening an episode must not hang on a slow network. */
export const REMOTE_READ_TIMEOUT_MS = 2500;

export interface PositionStore {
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
}

/** The cloud half. `ApiClient` satisfies it via a thin adapter (instances.ts);
 *  tests pass a fake. */
export interface RemotePositions {
  get(episodeKey: string): Promise<StoredPosition | null>;
  /** `keepalive` asks the transport to let the request outlive the page —
   *  the pagehide/freeze flush is exactly when the page is going away. */
  put(episodeKey: string, row: StoredPosition, opts: { keepalive: boolean }): Promise<unknown>;
}

export interface SaveOptions {
  /** Write to the cloud now, ignoring the throttle. */
  flush?: boolean;
  /** The page may be going away — see {@link RemotePositions.put}. */
  keepalive?: boolean;
}

function defaultStorage(): PositionStore | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Some WebKit privacy modes throw on localStorage access.
  }
  return null;
}

/** Parse a stored value. Accepts the pre-0.76.4 format (a bare number of ms,
 *  keyed by the episode's display id) as a position with no known write time,
 *  so any timestamped position — local or cloud — supersedes it. */
export function parseStored(raw: string | null): StoredPosition | null {
  if (raw === null) return null;
  const bare = Number(raw);
  if (raw.trim() !== "" && Number.isFinite(bare)) {
    return bare >= 0 ? { positionMs: bare, durationMs: null, updatedAtMs: 0 } : null;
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
      return {
        positionMs: v.positionMs,
        durationMs: typeof v.durationMs === "number" && Number.isFinite(v.durationMs) ? v.durationMs : null,
        updatedAtMs: v.updatedAtMs,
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

/** Remembers the last playback offset for each episode, locally and (when a
 *  remote is attached) in the cloud. */
export class PlaybackPositions {
  private readonly storage: PositionStore | null;
  private remote: RemotePositions | null;
  private readonly now: () => number;
  private readonly lastRemoteAt = new Map<string, number>();

  // Pass `null` storage to disable persistence; omit to use localStorage.
  constructor(
    storage?: PositionStore | null,
    opts: { remote?: RemotePositions | null; now?: () => number } = {},
  ) {
    this.storage = storage === undefined ? defaultStorage() : storage;
    this.remote = opts.remote ?? null;
    this.now = opts.now ?? Date.now;
  }

  /** Attach (or detach) the cloud half after construction. */
  setRemote(remote: RemotePositions | null): void {
    this.remote = remote;
    this.lastRemoteAt.clear();
  }

  private key(episodeKey: string): string {
    return KEY_PREFIX + episodeKey;
  }

  /**
   * Persist a position: locally always, to the cloud when `flush` is set or
   * the per-episode throttle has elapsed. Positions below {@link MIN_RESUME_MS}
   * are stored as 0 (you've effectively restarted the episode).
   */
  save(episodeKey: string, positionMs: number, durationMs: number | null = null, opts: SaveOptions = {}): void {
    if (!Number.isFinite(positionMs)) return;
    const row: StoredPosition = {
      positionMs: positionMs < MIN_RESUME_MS ? 0 : Math.round(positionMs),
      durationMs: durationMs !== null && Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : null,
      updatedAtMs: this.now(),
    };
    this.write(episodeKey, row, opts);
  }

  /** The episode played to the end: the next open, on any device, starts fresh. */
  finish(episodeKey: string, durationMs: number | null = null): void {
    this.write(
      episodeKey,
      {
        positionMs: 0,
        durationMs: durationMs !== null && Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : null,
        updatedAtMs: this.now(),
      },
      { flush: true },
    );
  }

  private write(episodeKey: string, row: StoredPosition, opts: SaveOptions): void {
    if (this.storage) {
      try {
        this.storage.setItem(this.key(episodeKey), JSON.stringify(row));
      } catch {
        // storage full / private mode — losing a resume point is non-fatal
      }
    }
    const remote = this.remote;
    if (!remote) return;
    const last = this.lastRemoteAt.get(episodeKey);
    if (!opts.flush && last !== undefined && row.updatedAtMs - last < REMOTE_INTERVAL_MS) return;
    this.lastRemoteAt.set(episodeKey, row.updatedAtMs);
    void remote.put(episodeKey, row, { keepalive: opts.keepalive ?? false }).catch(() => {
      // offline / signed out / cloud down — the local copy still resumes this
      // device, and the next save supersedes this one anyway
    });
  }

  /** The local copy, or null. `legacyId` is the episode's pre-0.76.4 key
   *  (its display id), read when nothing is stored under `episodeKey`. */
  loadLocal(episodeKey: string, legacyId?: string): StoredPosition | null {
    if (!this.storage) return null;
    try {
      const current = parseStored(this.storage.getItem(this.key(episodeKey)));
      if (current || legacyId === undefined || legacyId === episodeKey) return current;
      return parseStored(this.storage.getItem(this.key(legacyId)));
    } catch {
      return null;
    }
  }

  /** Where this episode was left, across devices: the newer of the local copy
   *  and the cloud's. Never rejects, and never waits on the cloud longer than
   *  `timeoutMs` — a slow or absent network resolves to the local copy. */
  async resolve(
    episodeKey: string,
    legacyId?: string,
    timeoutMs: number = REMOTE_READ_TIMEOUT_MS,
  ): Promise<StoredPosition | null> {
    const local = this.loadLocal(episodeKey, legacyId);
    const remote = this.remote;
    if (!remote) return local;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const fetched = remote.get(episodeKey).catch(() => null);
    try {
      const cloud = await Promise.race([fetched, timeout]);
      return newerPosition(local, cloud);
    } finally {
      clearTimeout(timer);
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
