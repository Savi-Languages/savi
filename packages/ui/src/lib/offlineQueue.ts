import { accountSubject } from "./accountSubject";
// Offline event queue, ported from ondoku's miningQueue pattern:
// put-keyed-by-id into IndexedDB, drain oldest-first against the API,
// remove each entry only after a successful post.
//
// Differences from ondoku (per the savi player spec):
// - Stop on network failure. If desktop identity is unavailable, hold
//   playback rows in order while unrelated cloud work continues. Permanent
//   cloud heard-ID conflicts stay queued without blocking later events.
// - When IndexedDB is unavailable (node/vitest, exotic webviews) a
//   same-shaped in-memory store is used; offline durability degrades to
//   session-lifetime but the code path stays identical.

import { importAccount } from "./netflixImport";
import { targetLanguage } from "./targets";

import type {
  FlagPayload,
  FlagResponse,
  HeardPayload,
  HeardResponse,
  HeardTextPayload,
  HeardTextResponse,
  MarkKnownPayload,
  MarkKnownResponse,
  EngagementSessionPayload,
  EventBatchPayload,
  PushResponse,
  ReviewRatePayload,
  ReviewRateResponse,
} from "./types";

// ── Event shapes ─────────────────────────────────────────────────────────

export interface QueuePayloadMap {
  vocabulary: { account: string; encounters: SurfaceEncounter[] };
  netflixImport: { account: string; sessions: EngagementSessionPayload[] };
  targetFeedback: { account: string; actions: unknown[] };
  flaggedWords: { account: string; actions: unknown[] };
  heard: HeardPayload;
  /** Cloud-bound playback exposure by line text (Drive-sourced episodes). */
  heardText: HeardTextPayload;
  flag: FlagPayload;
  markKnown: MarkKnownPayload;
  /** Engaged learning time (SV-21). Cloud-bound: unlike heard/flag there is
   *  no daemon on web, and the relisten player runs on both hosts. */
  session: EngagementSessionPayload;
  /** SV-20 reviewer rating (cloud; carries its own client UUIDs, so drain
   *  retries are idempotent server-side). */
  review: ReviewRatePayload;
  episodeGrade: { itemId: string; actionId: string; rating: string };
}

export type QueuedEventKind = keyof QueuePayloadMap;

export interface SurfaceEncounter {
  id: string;
  lang: string;
  surface: string;
  source: string;
  encounterContext: "line_incidental" | "bare";
  occurredAtMs: number;
  createdAtMs: number;
}

export type QueuedEvent = {
  [K in QueuedEventKind]: {
    id: string;
    account?: string;
    ts: number;
    /** Cloud identity only, never a bearer. Absent on pre-upgrade rows. */
    owner?: string;
    kind: K;
    payload: QueuePayloadMap[K];
  };
}[QueuedEventKind];

/** The slice of ApiClient that drain() needs (structurally satisfied by it). */
export interface EventPoster {
  readonly token?: string | null;
  readonly hasBaseUrl?: boolean;
  usesAccount?(token?: string | null): boolean;
  postHeard(
    payload: HeardPayload,
    accountBearer?: string,
  ): Promise<HeardResponse>;
  postHeardText(payload: HeardTextPayload): Promise<HeardTextResponse>;
  postFlag(payload: FlagPayload, accountBearer?: string): Promise<FlagResponse>;
  markKnown(payload: MarkKnownPayload): Promise<MarkKnownResponse>;
  postEvents(batch: EventBatchPayload): Promise<PushResponse>;
  postEpisodeGrade?(payload: QueuePayloadMap["episodeGrade"]): Promise<void>;
  postReviewRate(payload: ReviewRatePayload): Promise<ReviewRateResponse>;
}

// ── Stores ───────────────────────────────────────────────────────────────

export interface QueueStore {
  put(event: QueuedEvent): Promise<void>;
  getAll(): Promise<QueuedEvent[]>;
  delete(id: string): Promise<void>;
  count(): Promise<number>;
  claimLegacy(account: string, owner?: string): Promise<number>;
}

function eventOwner(event: QueuedEvent): string | undefined {
  if (event.owner) {
    try {
      const key = JSON.parse(event.owner);
      if (Array.isArray(key) && typeof key[1] === "string") return key[1];
    } catch {
      // Unknown owner formats stay quarantined.
    }
    return undefined;
  }
  if (event.account) return event.account;
  if (
    event.kind === "netflixImport" ||
    event.kind === "targetFeedback" ||
    event.kind === "flaggedWords" ||
    event.kind === "vocabulary"
  )
    return event.payload.account;
  return undefined;
}

function sortOldestFirst(events: QueuedEvent[]): QueuedEvent[] {
  return [...events].sort(
    (a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * In-memory fallback with IndexedDB put-by-key semantics (same id overwrites).
 */
export class MemoryQueueStore implements QueueStore {
  private map = new Map<string, QueuedEvent>();

  async put(event: QueuedEvent): Promise<void> {
    if (event.kind === "netflixImport" && this.map.has(event.id)) return;
    this.map.set(event.id, event);
  }
  async claimLegacy(account: string, owner?: string): Promise<number> {
    let claimed = 0;
    for (const [id, event] of this.map) {
      if (event.owner || eventOwner(event)) continue;
      this.map.set(id, { ...event, account, owner });
      claimed++;
    }
    return claimed;
  }

  async getAll(): Promise<QueuedEvent[]> {
    return sortOldestFirst([...this.map.values()]);
  }

  async delete(id: string): Promise<void> {
    this.map.delete(id);
  }

  async count(): Promise<number> {
    return this.map.size;
  }
}

const DB_NAME = "savi-player";
const DB_VERSION = 1;
const STORE_NAME = "event_queue";

export class IndexedDbQueueStore implements QueueStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(private readonly factory: IDBFactory = indexedDB) {}

  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      const opening = new Promise<IDBDatabase>((resolve, reject) => {
        const req = this.factory.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: "id" });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const forget = () => {
            if (this.dbPromise === opening) this.dbPromise = null;
          };
          db.onclose = forget;
          db.onversionchange = () => {
            db.close();
            forget();
          };
          resolve(db);
        };
        req.onerror = () =>
          reject(req.error ?? new Error("indexedDB open failed"));
      });
      this.dbPromise = opening;
      void opening.catch(() => {
        if (this.dbPromise === opening) this.dbPromise = null;
      });
    }
    return this.dbPromise;
  }

  private async withStore<T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const req = run(tx.objectStore(STORE_NAME));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () =>
        reject(tx.error ?? new Error("indexedDB transaction failed"));
      tx.onabort = () =>
        reject(tx.error ?? new Error("indexedDB transaction aborted"));
    });
  }

  async put(event: QueuedEvent): Promise<void> {
    if (event.kind === "netflixImport") {
      // The first accepted interpretation wins even if two tabs submit it.
      await this.withStore("readwrite", (store) => {
        const existing = store.getKey(event.id);
        existing.onsuccess = () => {
          if (existing.result === undefined) store.add(event);
        };
        return existing;
      });
      return;
    }
    await this.withStore("readwrite", (s) => s.put(event));
  }

  async getAll(): Promise<QueuedEvent[]> {
    const rows = await this.withStore(
      "readonly",
      (s) => s.getAll() as IDBRequest<QueuedEvent[]>,
    );
    return sortOldestFirst(rows ?? []);
  }

  async delete(id: string): Promise<void> {
    await this.withStore("readwrite", (s) => s.delete(id));
  }

  // One readwrite transaction also serializes recovery from different tabs.
  async claimLegacy(account: string, owner?: string): Promise<number> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const request = tx.objectStore(STORE_NAME).openCursor();
      let claimed = 0;
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const event = cursor.value as QueuedEvent;
        if (!event.owner && !eventOwner(event)) {
          cursor.update({ ...event, account, owner });
          claimed++;
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(claimed);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  }

  async count(): Promise<number> {
    return this.withStore("readonly", (s) => s.count());
  }
}

/** Feature-detect IndexedDB; vitest (node) exercises the memory fallback. */
export function createQueueStore(): QueueStore {
  if (typeof indexedDB !== "undefined") {
    try {
      return new IndexedDbQueueStore();
    } catch {
      // fall through to memory
    }
  }
  return new MemoryQueueStore();
}

// ── Queue ────────────────────────────────────────────────────────────────

function randomId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  // crypto.randomUUID needs a secure context; LAN-http dev does not have one.
  const rand = Math.random().toString(36).slice(2, 10);
  return `q-${Date.now().toString(36)}-${rand}`;
}

export interface DrainResult {
  posted: number;
  remaining: number;
  conflicts?: number;
  expired?: number;
  waitingForServer?: number;
}

export function describeQueueDrain(result: DrainResult): string {
  if (result.waitingForServer)
    return (
      `${describeQueueDrain({ ...result, waitingForServer: undefined })} ` +
      `${result.waitingForServer} listening uploads are waiting for a ` +
      `compatible server.`
    );
  if (result.expired)
    return (
      `${describeQueueDrain({ ...result, expired: undefined })} ` +
      `The server declined ${result.expired} listening ` +
      `retr${result.expired === 1 ? "y" : "ies"} as expired.`
    );
  if (result.conflicts)
    return (
      `Sent ${result.posted}. ${result.conflicts} listening ` +
      `event${result.conflicts === 1 ? "" : "s"} ` +
      `need${result.conflicts === 1 ? "s" : ""} sync repair and ` +
      `remain${result.conflicts === 1 ? "s" : ""} safely stored; ` +
      `${result.remaining} total still queued.`
    );
  return result.remaining === 0
    ? `Synced ${result.posted} event${result.posted === 1 ? "" : "s"}.`
    : `Sent ${result.posted}, ${result.remaining} still queued (backend ` +
        `unreachable?).`;
}

export class OfflineQueue {
  private draining = false;
  private drainingOwner: string | null | undefined;
  private followUp = false;
  private drainRequested = false;
  private waitingForDaemon = false;
  private receiptWait = new WeakMap<object, number>();

  constructor(
    private readonly store: QueueStore,
    private readonly account?: () => string | null,
    private readonly scope?: () => string | null,
  ) {}

  currentOwner(): string | null {
    return this.account?.() ?? null;
  }

  currentScope(): string | null {
    return this.scope?.() ?? null;
  }

  async enqueue<K extends QueuedEventKind>(
    kind: K,
    payload: QueuePayloadMap[K],
    options: {
      id?: string;
      ts?: number;
      owner?: string | null;
      scope?: string | null;
    } = {},
  ): Promise<QueuedEvent> {
    const owner =
      options.owner === undefined ? this.currentOwner() : options.owner;
    const scope =
      options.scope === undefined ? this.currentScope() : options.scope;
    if (scope && owner && JSON.parse(scope)[1] !== owner)
      throw new Error("Activity belongs to another account");
    if ((this.account && !owner) || (this.scope && !scope))
      throw new Error("Sign in before saving activity");
    const ts = options.ts ?? Date.now();
    const event = {
      ...(owner ? { account: owner } : {}),
      ...(scope ? { owner: scope } : {}),
      id: options.id ?? randomId(),
      ts,
      kind,
      payload:
        kind === "heardText"
          ? {
              ...payload,
              occurredAtMs: (payload as HeardTextPayload).occurredAtMs ?? ts,
            }
          : payload,
    } as QueuedEvent;
    await this.store.put(event); // put-by-id: re-enqueueing the same id dedupes
    return event;
  }

  async pendingEpisodeGrades() {
    const ids = new Set<string>();
    for (const event of await this.store.getAll()) {
      if (event.kind === "episodeGrade" && this.eligible(event))
        ids.add(event.payload.itemId);
    }
    return ids;
  }

  async pendingNetflixImports(account: string): Promise<Set<string>> {
    const pending = new Set<string>();
    for (const event of await this.store.getAll()) {
      if (
        this.eligible(event) &&
        event.kind === "netflixImport" &&
        event.payload.account === account
      )
        pending.add(event.id);
    }
    return pending;
  }

  /** Apply queued dismissals while the cloud still has an older snapshot. */
  async pendingTargetDismissals(
    account: string,
    lang: string,
    tmdb: number,
  ): Promise<Set<string>> {
    const hidden = new Set<string>();
    const language = targetLanguage(lang);
    if (!language) return hidden;
    for (const event of await this.store.getAll()) {
      if (event.kind !== "targetFeedback" || event.payload.account !== account)
        continue;
      for (const raw of event.payload.actions) {
        if (!raw || typeof raw !== "object") continue;
        const action = raw as Record<string, unknown>;
        if (
          typeof action.lang !== "string" ||
          targetLanguage(action.lang) !== language ||
          typeof action.lemma !== "string"
        )
          continue;
        if (
          action.kind === "target_dismissed_known" ||
          (action.kind === "target_dismissed_not_this" &&
            typeof action.source === "string" &&
            action.source.startsWith(`episode:${tmdb}:S`))
        )
          hidden.add(action.lemma);
      }
    }
    return hidden;
  }

  async count(): Promise<number> {
    if (!this.account) return this.store.count();
    return (await this.store.getAll()).filter((row) => this.eligible(row))
      .length;
  }

  private eligible(event: QueuedEvent): boolean {
    const user = this.account?.();
    if (event.owner && event.owner !== this.scope?.()) return false;
    if (!this.account) return true;
    return (
      !!user &&
      eventOwner(event) === user &&
      (!event.account || event.account === user)
    );
  }

  async recoverableCount(): Promise<number> {
    return (await this.store.getAll()).filter(
      (event) => !event.owner && !eventOwner(event),
    ).length;
  }

  /**
   * User-confirmed ownership only. Preserve original IDs, ordering and
   * payloads.
   */
  async recoverLegacy(expectedAccount: string): Promise<number> {
    if (!expectedAccount || this.account?.() !== expectedAccount)
      throw Error(
        "Account changed. Reopen Settings before recovering activity.",
      );
    const key = this.scope?.();
    if (this.scope && !key) throw Error("Account changed. Reopen Settings.");
    return this.store.claimLegacy(expectedAccount, key ?? undefined);
  }

  /**
   * Preserved events with unknown ownership or belonging to another account.
   */
  async retainedCount(): Promise<number> {
    return (await this.store.count()) - (await this.count());
  }

  /**
   * Post queued events oldest-first. Stops on transient/network failures,
   * leaving the failed event and everything after it queued for the next drain.
   * Heard-ID conflicts are retained and reported without blocking later events.
   * Single-flight: concurrent calls return without posting.
   */
  async drain(
    cloudApi: EventPoster,
    daemonApi: EventPoster,
  ): Promise<DrainResult> {
    if (this.draining) {
      this.drainRequested = true;
      if (
        (this.scope?.() ?? this.account?.()) !== this.drainingOwner ||
        (this.waitingForDaemon && daemonApi.usesAccount?.(cloudApi.token))
      )
        this.followUp = true;
      return { posted: 0, remaining: await this.count() };
    }
    this.draining = true;
    this.waitingForDaemon = false;
    let denied: string | undefined;
    const missing = new Set<string>();
    this.drainingOwner = this.scope?.() ?? this.account?.();
    try {
      // Each tab re-reads the store inside the lock. Memory stores are local.
      const locks =
        this.store instanceof IndexedDbQueueStore
          ? globalThis.navigator?.locks
          : undefined;
      const deliver = async () => {
        let posted = 0;
        let conflicts = 0;
        let expired = 0;
        let waitingForServer = 0;
        let interrupted = false;
        const attempted = new Set<string>();
        do {
          this.drainRequested = false;
          const events = await this.store.getAll();
          for (const event of events) {
            if ((this.scope?.() ?? this.account?.()) !== this.drainingOwner) {
              interrupted = true;
              break;
            }
            if (attempted.has(event.id)) continue;
            attempted.add(event.id);
            // Legacy unowned events are retained but never attributed to a new
            // user.
            if (!this.eligible(event)) continue;
            let token: string | undefined;
            if (this.account) {
              try {
                token = cloudApi.token ?? undefined;
                if (accountSubject(token) !== eventOwner(event)) continue;
              } catch {
                continue;
              }
            }
            const playback = event.kind === "heard" || event.kind === "flag";
            if (playback) {
              // Once a playback row waits, later rows must not overtake it.
              if (
                this.waitingForDaemon ||
                denied ||
                missing.has(event.payload.episodeId)
              )
                continue;
              if (
                daemonApi.hasBaseUrl === false ||
                (this.account && (!token || !daemonApi.usesAccount?.(token)))
              ) {
                this.waitingForDaemon = true;
                continue;
              }
            }
            if (
              event.kind === "heardText" &&
              event.payload.requireReceipt &&
              (this.receiptWait.get(cloudApi) ?? 0) > Date.now()
            ) {
              waitingForServer += 1;
              continue;
            }
            if (event.kind === "netflixImport") {
              try {
                if (
                  importAccount(cloudApi.token ?? "") !== event.payload.account
                )
                  continue;
              } catch {
                continue;
              } // Keep another account's batch without blocking this one.
            }
            if (event.kind === "targetFeedback") {
              try {
                if (accountSubject(cloudApi.token) !== event.payload.account)
                  continue;
              } catch {
                continue;
              }
            }
            try {
              const result = await postEvent(
                cloudApi,
                daemonApi,
                event,
                playback ? token : undefined,
              );
              if (result === "expired") {
                await this.store.delete(event.id);
                expired += 1;
                continue;
              }
            } catch (error) {
              if (
                playback &&
                token &&
                error &&
                typeof error === "object" &&
                "status" in error
              ) {
                // A deleted episode or missing line must not block every other
                // episode. Keep its rows and IDs in case the sidecar returns.
                if (error.status === 404) {
                  missing.add(event.payload.episodeId);
                  continue;
                }
                // The scoped outbox returns 409 while sign-in is pending.
                if ([401, 403, 409].includes(Number(error.status))) {
                  denied = token;
                  continue;
                }
              }
              if (
                event.kind === "heardText" &&
                event.payload.requireReceipt &&
                error &&
                typeof error === "object" &&
                "status" in error &&
                [404, 410, 501].includes(Number(error.status))
              ) {
                this.receiptWait.set(cloudApi, Date.now() + 5 * 60_000);
                waitingForServer += 1;
                continue; // Retain immutable upload; no legacy fallback.
              }
              if (
                event.kind === "heardText" &&
                error &&
                typeof error === "object" &&
                "status" in error &&
                (error.status === 409 || error.status === 400)
              ) {
                conflicts += 1;
                // Keep original ID/payload; never silently discard or relabel
                // it.
                continue;
              }
              interrupted = true;
              break;
            }
            await this.store.delete(event.id);
            posted += 1;
          }
          const remaining = await this.count();
          if (!this.drainRequested || interrupted)
            return {
              posted,
              remaining,
              ...(conflicts ? { conflicts } : {}),
              ...(expired ? { expired } : {}),
              ...(waitingForServer ? { waitingForServer } : {}),
            };
        } while (true);
      };
      return await (locks
        ? locks.request(`${DB_NAME}:${STORE_NAME}`, deliver)
        : deliver());
    } finally {
      this.draining = false;
      // A refresh may have finished before the rejection arrived. Never
      // immediately retry the same rejected credential.
      if (denied && !this.followUp) {
        try {
          const next = cloudApi.token;
          if (next !== denied && daemonApi.usesAccount?.(next))
            this.followUp = true;
        } catch {
          // Storage unavailable. Leave the row for a later drain.
        }
      }
      if (this.followUp) {
        this.followUp = false;
        void this.drain(cloudApi, daemonApi).catch(() => {});
      }
    }
  }
}

// Route by destination: heard/flag are LOCAL re-listen playback events (the
// daemon records them into its outbox); heardText is the Drive-sourced
// equivalent tokenized in the CLOUD; markKnown is a words action (the cloud);
// session is engaged time, cloud-bound because web has no daemon at all.
/** Integer milliseconds, as the server's i64 columns demand. The 0.76.4 clock
 *  could stamp fractional times; those rows are already sitting in queues, and
 *  a 422 on the head of the queue blocks everything behind it. */
function wholeMs(s: EngagementSessionPayload): EngagementSessionPayload {
  return {
    ...s,
    engagedMs: Math.round(s.engagedMs),
    startedAtMs: Math.round(s.startedAtMs),
    endedAtMs: Math.round(s.endedAtMs),
  };
}

// Preserve the desktop activity's identity even if the first response is lost.
// Cloud receipts use the eventId contract below.
function queuedLine<T extends { occurredAtMs?: number }>(event: {
  id: string;
  ts: number;
  payload: T;
}) {
  return {
    ...event.payload,
    queueId: event.id,
    occurredAtMs: Math.round(event.payload.occurredAtMs ?? event.ts),
  };
}

async function postEvent(
  cloudApi: EventPoster,
  daemonApi: EventPoster,
  event: QueuedEvent,
  accountBearer?: string,
): Promise<void | "expired"> {
  switch (event.kind) {
    case "vocabulary":
      if (accountSubject(cloudApi.token) !== event.payload.account)
        throw Error("Vocabulary belongs to another account");
      await cloudApi.postEvents({ encounters: event.payload.encounters });
      return;
    case "netflixImport":
      if (importAccount(cloudApi.token ?? "") !== event.payload.account)
        throw new Error("Import belongs to another account");
      await cloudApi.postEvents({ sessions: event.payload.sessions });
      break;
    case "flaggedWords":
    case "targetFeedback":
      if (accountSubject(cloudApi.token) !== event.payload.account)
        throw new Error("Learning action belongs to another account");
      await cloudApi.postEvents({ actions: event.payload.actions });
      return;
    case "heard":
      await daemonApi.postHeard(queuedLine(event), accountBearer);
      return;
    case "heardText":
      // Queue identity is persisted before network I/O, including legacy q-...
      // IDs. A native producer may already have its own durable ID. Never mint
      // an ID while draining: a lost response must retry the same one.
      const eventId = event.payload.eventId ?? event.id;
      const result = await cloudApi.postHeardText({
        ...event.payload,
        eventId,
        occurredAtMs: event.payload.occurredAtMs ?? event.ts,
      });
      if (
        event.payload.requireReceipt &&
        (result.eventId !== eventId || result.expired)
      ) {
        throw new Error(
          "Listening upload did not return its receipt; retained for retry",
        );
      }
      return result.expired ? "expired" : undefined;
    case "flag":
      await daemonApi.postFlag(queuedLine(event), accountBearer);
      return;
    case "markKnown":
      await cloudApi.markKnown(event.payload);
      return;
    case "session":
      await cloudApi.postEvents({ sessions: [wholeMs(event.payload)] });
      return;
    case "episodeGrade":
      if (!cloudApi.postEpisodeGrade)
        throw Error("Episode review is unavailable");
      await cloudApi.postEpisodeGrade(event.payload);
      return;
    case "review":
      await cloudApi.postReviewRate(event.payload);
      return;
  }
}
