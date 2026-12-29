// A daemon episode and its Drive copy share a resume point within an
// account. Hash the episode key before sync to keep titles out of request
// logs and prevent embedded slashes from splitting the route.
// Save locally first. Delay ordinary writes during the initial cloud read
// so a stale checkpoint cannot overwrite newer progress on another device.
// Once playback or seeking begins, a late read must not move the listener.
// Retain unsent checkpoints across restarts until the server acknowledges.
import { sha256Hex } from "./sha256";
import { withRequestTimeout } from "./requestTimeout";
import {
  type RemotePositions,
  type PositionStore,
  type StoredPosition,
  type SaveOptions,
  parseStored,
} from "./playback/checkpoints";
import { MIN_RESUME_MS } from "./playback/resume";
export {
  MIN_RESUME_MS,
  END_GUARD_MS,
  playbackDisplayDurationMs,
  playbackCheckpointDue,
  nativeCheckpointMayStart,
  resumePositionMs,
  resolveResumePositionMs,
} from "./playback/resume";
export {
  LATE_ANSWER_WINDOW_MS,
  type PositionStore,
  type StoredPosition,
  type Provisional,
  type RemotePositions,
  type SaveOptions,
  parseStored,
  newerPosition,
  decidedUpdatedAtMs,
  followsCloud,
  openingPosition,
} from "./playback/checkpoints";

/** Rows written before 0.76.12, or with no account set: no known owner. */
const KEY_PREFIX = "savi.pos:";

/** An account's rows: `savi.pos.u:<userId>:<episodeKey>`. A different prefix,
 *  so no episode key can forge one. */
const USER_KEY_PREFIX = "savi.pos.u:";

/** The unscoped keys an episode's row may sit under, newest format first. */
function legacyKeysOf(episodeKey: string, legacyId?: string): string[] {
  const keys = [KEY_PREFIX + episodeKey];
  if (legacyId !== undefined && legacyId !== episodeKey)
    keys.push(KEY_PREFIX + legacyId);
  return keys;
}

/** How long to wait before asking the cloud again after it couldn't answer
 *  (the last delay repeats). An unavailable answer decides nothing — see
 *  {@link PlaybackPositions.readUntilAnswered}. */
export const REMOTE_RETRY_MS: readonly number[] = [
  2_000, 5_000, 15_000, 30_000, 60_000,
];

/** At most one cloud write per episode per this interval while playing. Flush
 *  moments (pause, hide, freeze, close, finish) bypass it. */
export const REMOTE_INTERVAL_MS = 30_000;

/** The longest cloud writes for an episode wait on its read. A read that
 *  hangs (no answer, no error) must not stop this device ever syncing. */
export const REMOTE_HOLD_MAX_MS = 20_000;

/**
 * Wrap the cloud half so a MISSING endpoint is noticed, once. Every failure is
 * already survivable (the local copy resumes this device), which is exactly
 * what makes a 404 dangerous: a cloud that predates `/v2/playback-positions`
 * — a stale deploy, or a PR's web preview, which talks to the live cloud —
 * turns cross-device resume off with no visible symptom except "the other
 * device didn't pick up where I left off". Errors still propagate unchanged.
 *
 * After that first 404 the route is not called again for the rest of the
 * session: every call fails at once with the same error. Otherwise each
 * episode open and every 30 s of playback would add a 404 to the cloud logs.
 */
export function noticeMissingRoute(
  remote: RemotePositions,
  onMissing: () => void,
): RemotePositions {
  let missing: unknown = null;
  const check = (e: unknown): never => {
    if (
      missing === null &&
      (e as { status?: unknown } | null)?.status === 404
    ) {
      missing = e;
      try {
        onMissing();
      } catch {
        // a reporting failure must not become a playback failure
      }
    }
    throw e;
  };
  return {
    get: (keyHash) =>
      missing !== null
        ? Promise.reject(missing)
        : remote.get(keyHash).catch(check),
    put: (keyHash, row, opts) =>
      missing !== null
        ? Promise.reject(missing)
        : remote.put(keyHash, row, opts).catch(check),
  };
}

/** SHA-256 hex of an episode identity — the key the cloud sees. Computed
 *  synchronously (`sha256Hex`), so it works on a plain-http LAN host with no
 *  WebCrypto; async only to keep the store's injectable `hash` signature. */
export async function playbackKeyHash(
  identity: string,
): Promise<string | null> {
  return sha256Hex(identity);
}

function defaultStorage(): PositionStore | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Some WebKit privacy modes throw on localStorage access.
  }
  return null;
}

/** Remembers the last playback offset for each episode, locally and (when a
 *  remote is attached) in the cloud. */
export class PlaybackPositions {
  private readonly storage: PositionStore | null;
  private remote: RemotePositions | null;
  private readonly now: () => number;
  private readonly hash: (identity: string) => Promise<string | null>;
  private readonly lastRemoteAt = new Map<string, number>();
  /** Resolved key hashes, so a write from a `freeze` handler can go out
   *  SYNCHRONOUSLY — a frozen page runs no further tasks to await a digest. */
  private readonly hashes = new Map<string, string | null>();
  /** Episodes whose cloud read hasn't settled: their writes wait here
   *  (latest only) and go out when it does. */
  private readonly held = new Map<
    string,
    { row: StoredPosition | null; keepalive: boolean }
  >();
  /** The signed-in account whose local rows these are (null: unscoped). */
  private user: string | null = null;
  private session = 0;
  private retrying?: Promise<void>;

  // Pass `null` storage to disable persistence; omit to use localStorage.
  constructor(
    storage?: PositionStore | null,
    opts: {
      remote?: RemotePositions | null;
      now?: () => number;
      hash?: (identity: string) => Promise<string | null>;
    } = {},
  ) {
    this.storage = storage === undefined ? defaultStorage() : storage;
    this.remote = opts.remote ?? null;
    this.now = opts.now ?? Date.now;
    this.hash = opts.hash ?? playbackKeyHash;
  }

  /** Attach (or detach) the cloud half after construction. */
  setRemote(remote: RemotePositions | null): void {
    this.session++;
    this.retrying = undefined;
    this.remote = remote;
    this.lastRemoteAt.clear();
    this.held.clear();
  }

  /** Whose local rows to read and write — the auth gate sets it on sign-in
   *  (null on sign-out). Only explicitly recovered rows change ownership. */
  setUser(userId: string | null): void {
    const user = userId || null;
    if (user === this.user) return;
    this.session++;
    this.retrying = undefined;
    this.user = user;
    this.lastRemoteAt.clear();
    this.held.clear();
  }

  private async hashOf(episodeKey: string): Promise<string | null> {
    if (this.hashes.has(episodeKey)) return this.hashes.get(episodeKey) ?? null;
    let h: string | null = null;
    try {
      h = await this.hash(episodeKey);
    } catch {
      h = null;
    }
    this.hashes.set(episodeKey, h);
    return h;
  }

  private key(episodeKey: string): string {
    return this.user === null
      ? KEY_PREFIX + episodeKey
      : `${USER_KEY_PREFIX}${this.user}:${episodeKey}`;
  }

  /**
   * Persist a position: locally always, to the cloud when `flush` is set or
   * the per-episode throttle has elapsed. Positions below {@link MIN_RESUME_MS}
   * are stored as 0 (you've effectively restarted the episode).
   */
  save(
    episodeKey: string,
    positionMs: number,
    durationMs: number | null = null,
    opts: SaveOptions = {},
  ): void {
    if (!Number.isFinite(positionMs)) return;
    const now = this.now();
    const restarted = positionMs < MIN_RESUME_MS;
    const row: StoredPosition = {
      positionMs: restarted ? 0 : Math.round(positionMs),
      durationMs:
        durationMs !== null && Number.isFinite(durationMs) && durationMs > 0
          ? Math.round(durationMs)
          : null,
      updatedAtMs:
        opts.observedAtMs !== undefined
          ? Math.min(opts.observedAtMs, now)
          : now,
      ...(opts.provisional ? { provisional: opts.provisional } : {}),
    };
    // A near-zero position stays on this device. Sent to the cloud it would
    // read as "start fresh" with a new clock and wipe the other device's
    // spot — exactly what a first open + quick Play produces. Only `finish()`
    // tells other devices to start over.
    this.write(
      episodeKey,
      row,
      opts,
      !restarted && !opts.localOnly && !opts.provisional,
    );
  }

  /**
   * The episode played to the end: the next open, on any device, starts fresh.
   */
  finish(episodeKey: string, durationMs: number | null = null): void {
    this.write(
      episodeKey,
      {
        positionMs: 0,
        durationMs:
          durationMs !== null && Number.isFinite(durationMs) && durationMs > 0
            ? Math.round(durationMs)
            : null,
        updatedAtMs: this.now(),
      },
      { flush: true },
      true,
    );
  }

  private write(
    episodeKey: string,
    row: StoredPosition,
    opts: SaveOptions,
    toCloud: boolean,
  ): void {
    if (this.storage) {
      try {
        this.storage.setItem(this.key(episodeKey), JSON.stringify(row));
      } catch {
        // storage full / private mode — losing a resume point is non-fatal
      }
    }
    if (!this.remote || !toCloud) return;
    // Only deliberate, cloud-eligible saves reach this point. Never infer
    // ownership or intent from old local, near-zero, or provisional rows.
    if (this.user && this.storage) {
      try {
        this.storage.setItem(this.outbox() + episodeKey, JSON.stringify(row));
      } catch {
        // The immediate cloud write can still succeed on a full device.
      }
    }
    const last = this.lastRemoteAt.get(episodeKey);
    if (
      !opts.flush &&
      last !== undefined &&
      row.updatedAtMs - last < REMOTE_INTERVAL_MS
    )
      return;
    this.lastRemoteAt.set(episodeKey, row.updatedAtMs);
    const keepalive = opts.keepalive ?? false;
    const hold = this.held.get(episodeKey);
    if (hold && !keepalive) {
      // The read hasn't answered yet: keep only the newest write.
      hold.row = row;
      return;
    }
    // A keepalive write (pagehide / freeze) goes out NOW even mid-read: the
    // page may be discarded before the read settles, and the hold's cap
    // timer never fires on a dead page. It also supersedes anything held.
    if (hold) hold.row = null;
    void this.sendRemote(episodeKey, row, keepalive);
  }

  private outbox() {
    return "savi.pos.pending:" + encodeURIComponent(this.user ?? "") + ":";
  }

  private pendingKeys(): string[] {
    const storage = this.storage;
    if (!this.user || !storage?.key) return [];
    const prefix = this.outbox();
    const keys: string[] = [];
    for (let i = 0; i < (storage.length ?? 0); i++) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    return keys;
  }

  pendingCount() {
    return this.pendingKeys().length;
  }

  retryPending(): Promise<void> {
    if (this.retrying) return this.retrying;
    const session = this.session;
    const retry = async () => {
      const prefix = this.outbox();
      for (const key of this.pendingKeys()) {
        if (session !== this.session || !this.remote) return;
        const episode = key.slice(prefix.length);
        if (this.held.has(episode)) continue;
        const row = parseStored(this.storage?.getItem(key) ?? null);
        if (!row || row.provisional) continue;
        // Retain the original clock. Retrying an old phone's last save
        // must not beat a newer position already in the account.
        if (!(await this.sendRemote(episode, row, false))) break;
      }
    };
    this.retrying = retry().finally(() => {
      if (session === this.session) this.retrying = undefined;
    });
    return this.retrying;
  }

  private async sendRemote(
    episodeKey: string,
    stored: StoredPosition,
    keepalive: boolean,
  ): Promise<boolean> {
    const remote = this.remote;
    if (!remote) return false;
    const session = this.session;
    // The wire row: `provisional` is this device's bookkeeping only.
    const row: StoredPosition = {
      positionMs: stored.positionMs,
      durationMs: stored.durationMs,
      updatedAtMs: stored.updatedAtMs,
    };
    try {
      // A cached hash keeps the pagehide/freeze send synchronous.
      const cached = this.hashes.get(episodeKey);
      const hash =
        cached === undefined ? await this.hashOf(episodeKey) : cached;
      if (hash === null || session !== this.session) return false;
      const reply = await withRequestTimeout(() =>
        remote.put(hash, row, { keepalive }),
      );
      if (this.user && session === this.session && this.storage) {
        const key = this.outbox() + episodeKey;
        // A late acknowledgement must not remove a newer checkpoint.
        const sent = JSON.stringify(row);
        if (this.storage.getItem(key) === sent) {
          // The API returns the winning position even for a stale write.
          // Keep it for the next offline open if nobody has moved since.
          const winner = parseStored(JSON.stringify(reply) ?? null);
          const local = this.key(episodeKey);
          if (
            winner &&
            winner.updatedAtMs > row.updatedAtMs &&
            this.storage.getItem(local) === sent
          )
            this.storage.setItem(local, JSON.stringify(winner));
          this.storage.removeItem(key);
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  /** An unscoped resume point on a shared device has no known owner.
   *  Signed-in listeners can explicitly claim it via recoverLegacy. */
  loadLocal(episodeKey: string, legacyId?: string): StoredPosition | null {
    const storage = this.storage;
    if (!storage) return null;
    try {
      const own = parseStored(storage.getItem(this.key(episodeKey)));
      if (own) return own;
      const legacyKeys = legacyKeysOf(episodeKey, legacyId);
      if (this.user === null) {
        // Unscoped: the legacy rows ARE this store's rows.
        for (const k of legacyKeys.slice(1)) {
          const row = parseStored(storage.getItem(k));
          if (row) return row;
        }
        return null;
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Ask the cloud where this episode was left. Resolves the row, `null` when
   * the cloud has none, or `undefined` when it couldn't say (offline, signed
   * out, not deployed). Never rejects and never times out —
   * the caller applies a late answer itself. Until it settles (or
   * {@link REMOTE_HOLD_MAX_MS} passes), cloud writes for this episode are held.
   */
  readRemote(episodeKey: string): Promise<StoredPosition | null | undefined> {
    const remote = this.remote;
    if (!remote) return Promise.resolve(undefined);
    const session = this.session;
    if (!this.held.has(episodeKey))
      this.held.set(episodeKey, { row: null, keepalive: false });
    let released = false;
    const release = () => {
      if (released || session !== this.session) return;
      released = true;
      const hold = this.held.get(episodeKey);
      this.held.delete(episodeKey);
      if (hold?.row) void this.sendRemote(episodeKey, hold.row, hold.keepalive);
    };
    const cap = setTimeout(release, REMOTE_HOLD_MAX_MS);
    return this.hashOf(episodeKey)
      .then((h) =>
        h === null || session !== this.session ? undefined : remote.get(h),
      )
      .then(
        (row) =>
          session !== this.session || row === undefined
            ? undefined
            : row === null
              ? null
              : (parseStored(JSON.stringify(row)) ?? undefined),
        () => undefined,
      )
      .finally(() => {
        clearTimeout(cap);
        release();
      });
  }

  /**
   * Ask the cloud until it ACTUALLY answers — a row, or `null` for none — and
   * hand that to `onAnswer`, once. "Couldn't say" is not an answer: a failed
   * read, or one that hangs past {@link REMOTE_HOLD_MAX_MS}, is asked again
   * after {@link REMOTE_RETRY_MS}. A caller deciding on "couldn't say" would
   * treat its own provisional local row as the winner and send it over a
   * newer position the cloud simply failed to report. Nothing is asked
   * without a remote. Returns a cancel function.
   */
  readUntilAnswered(
    episodeKey: string,
    onAnswer: (row: StoredPosition | null) => void,
  ): () => void {
    const session = this.session;
    let done = false;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    // At most one read is unanswered-and-not-yet-retried at a time.
    let hangTimer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      if (done || !this.remote || session !== this.session) return;
      let retried = false;
      const retry = () => {
        if (done || retried) return;
        retried = true;
        retryTimer = setTimeout(
          ask,
          REMOTE_RETRY_MS[Math.min(attempt++, REMOTE_RETRY_MS.length - 1)],
        );
      };
      // A hung read is asked again; if it answers after all, that still counts.
      const hang = setTimeout(retry, REMOTE_HOLD_MAX_MS);
      hangTimer = hang;
      void this.readRemote(episodeKey).then((row) => {
        clearTimeout(hang);
        if (done || session !== this.session) return;
        if (row === undefined) {
          retry();
          return;
        }
        done = true;
        clearTimeout(retryTimer);
        onAnswer(row);
      });
    };
    ask();
    return () => {
      done = true;
      clearTimeout(retryTimer);
      clearTimeout(hangTimer);
    };
  }

  /** An earlier session offered for explicit recovery, in ms. */
  legacyPosition(episodeKey: string, legacyId?: string): number | null {
    if (!this.storage || this.user === null) return null;
    try {
      for (const k of legacyKeysOf(episodeKey, legacyId)) {
        const row = parseStored(this.storage.getItem(k));
        if (row && row.positionMs >= MIN_RESUME_MS) return row.positionMs;
      }
    } catch {
      // treat as absent
    }
    return null;
  }

  /** Move an unscoped row under the account that claimed it. Like a legacy
   *  row it has no known write time, so it can't overwrite the account's own
   *  cloud position. Throws if the account changed since the offer was made. */
  recoverLegacy(
    episodeKey: string,
    expectedAccount: string,
    legacyId?: string,
  ): number | null {
    if (!expectedAccount || this.user !== expectedAccount)
      throw Error(
        "Account changed. Reopen this episode before recovering its position.",
      );
    const legacy = this.legacyPosition(episodeKey, legacyId);
    if (legacy === null || !this.storage) return null;
    // Remove only after the durable write; a quota failure leaves the original
    // intact.
    this.storage.setItem(
      this.key(episodeKey),
      JSON.stringify({ positionMs: legacy, durationMs: null, updatedAtMs: 0 }),
    );
    for (const k of legacyKeysOf(episodeKey, legacyId))
      this.storage.removeItem(k);
    return legacy;
  }
}
