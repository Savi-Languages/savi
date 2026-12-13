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
//      close). Keep the latest unsent checkpoint for each signed-in account
//      and episode until the server acknowledges it, even across a restart.
// On open the player applies the local copy at once and the cloud's answer
// when it arrives (`readRemote`), keeping whichever is NEWER — unless the
// listener has already played or seeked by then. Cloud writes for an episode
// are HELD until its read settles: otherwise a cold-start-slow GET could read
// back our own stale write and the newer position from the other device would
// never be seen.
//
// The cloud never sees the episode identity, only its SHA-256: a raw
// `ingest:<show/episode>` key holds `/` (Firebase decodes `%2F` before it
// forwards, splitting the path) and names the show in every request log.
//
// Keyed by the episode's durable identity (`episodeKey` in driveLibrary), so a
// daemon episode and its Drive copy share one resume point. The store and the
// "where should I start?" decision are split so the decision is pure and
// unit-testable (vitest runs in node, no DOM).
//
// Local rows belong to the signed-in account (0.76.12, `setUser`): on a shared
// device two accounts can see the same capture, and ranking one's local row
// against the other's cloud row put the first account's position into the
// second account's cloud.

import { sha256Hex } from "./sha256";
import { withRequestTimeout } from "./requestTimeout";

/** Rows written before 0.76.12, or with no account set: no known owner. */
const KEY_PREFIX = "savi.pos:";
/** An account's rows: `savi.pos.u:<userId>:<episodeKey>`. A different prefix,
 *  so no episode key can forge one. */
const USER_KEY_PREFIX = "savi.pos.u:";

/** How long to wait before asking the cloud again after it couldn't answer
 *  (the last delay repeats). An unavailable answer decides nothing — see
 *  {@link PlaybackPositions.readUntilAnswered}. */
export const REMOTE_RETRY_MS: readonly number[] = [
  2_000, 5_000, 15_000, 30_000, 60_000,
];

/**
 * Below this, a position isn't worth remembering — you'd barely have started.
 */
export const MIN_RESUME_MS = 3000;

/** Within this of the end, treat the episode as finished and start fresh
 *  rather than resuming two seconds before the credits. */
export const END_GUARD_MS = 3000;

/** At most one cloud write per episode per this interval while playing. Flush
 *  moments (pause, hide, freeze, close, finish) bypass it. */
export const REMOTE_INTERVAL_MS = 30_000;

/** The longest cloud writes for an episode wait on its read. A read that
 *  hangs (no answer, no error) must not stop this device ever syncing. */
export const REMOTE_HOLD_MAX_MS = 20_000;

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
function legacyKeysOf(episodeKey: string, legacyId?: string): string[] {
  const keys = [KEY_PREFIX + episodeKey];
  if (legacyId !== undefined && legacyId !== episodeKey)
    keys.push(KEY_PREFIX + legacyId);
  return keys;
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
   *  (null on sign-out). Each account sees only its own rows, plus legacy
   *  unscoped ones, which the first account to open them adopts
   *  ({@link loadLocal}). */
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

  /** The local copy, or null. `legacyId` is the episode's pre-0.76.4 key
   *  (its display id), read when nothing is stored under `episodeKey`.
   *
   *  With an account set, an unscoped row (written before 0.76.12) has no
   *  known owner. The first account to open the episode ADOPTS it: it moves
   *  under that account, so no later account can see it, and loses its
   *  write time (`updatedAtMs: 0`, like a pre-0.76.4 bare number). It still
   *  resumes this device when the cloud has nothing newer, but any position
   *  the account itself saved elsewhere beats it, so a row that may be
   *  somebody else's can't overwrite this account's cloud row. */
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
      let adopted: StoredPosition | null = null;
      for (const k of legacyKeys) {
        const row = parseStored(storage.getItem(k));
        if (row && !adopted)
          adopted = {
            positionMs: row.positionMs,
            durationMs: row.durationMs,
            updatedAtMs: 0,
          };
        if (row) storage.removeItem(k);
      }
      if (adopted)
        storage.setItem(this.key(episodeKey), JSON.stringify(adopted));
      return adopted;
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

  /** An unscoped row this account could claim by hand ({@link recoverLegacy}),
   *  in ms. Opening the episode adopts it anyway ({@link loadLocal}), so this
   *  is only ever non-null before that first open. */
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

  /** Move an unscoped row under the account that claimed it. Like an adopted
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

/**
 * Where playback should start given a saved position and the episode's known
 * duration. Returns 0 (start fresh) when there's nothing worth resuming, or
 * the saved spot is within {@link END_GUARD_MS} of the end, or it lands past
 * the end entirely — the latter happens when a takes-dashboard rebuild
 * shortened the condensed episode under a stale saved position. Pure.
 */
export function resumePositionMs(
  savedMs: number | null,
  durationMs: number,
): number {
  if (
    savedMs === null ||
    !Number.isFinite(savedMs) ||
    savedMs < MIN_RESUME_MS
  ) {
    return 0;
  }
  if (
    Number.isFinite(durationMs) &&
    durationMs > 0 &&
    savedMs >= durationMs - END_GUARD_MS
  ) {
    return 0;
  }
  return savedMs;
}
