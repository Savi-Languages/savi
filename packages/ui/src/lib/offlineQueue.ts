import { accountSubject } from "./accountSubject";
// Offline event queue, ported from ondoku's miningQueue pattern:
// put-keyed-by-id into IndexedDB, drain oldest-first against the API,
// remove each entry only after a successful post.
//
// Differences from ondoku (per the savi player spec):
// - drain() stops on the FIRST failure (events must reach the daemon in
//   order — a heard/flag stream is meaningless shuffled), instead of
//   skip-and-continue.
// - When IndexedDB is unavailable (node/vitest, exotic webviews) a
//   same-shaped in-memory store is used; offline durability degrades to
//   session-lifetime but the code path stays identical.

import { importAccount } from "./netflixImport";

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
    kind: K;
    payload: QueuePayloadMap[K];
  };
}[QueuedEventKind];

/** The slice of ApiClient that drain() needs (structurally satisfied by it). */
export interface EventPoster {
  readonly token?: string | null;
  readonly hasBaseUrl?: boolean;
  postHeard(payload: HeardPayload): Promise<HeardResponse>;
  postHeardText(payload: HeardTextPayload): Promise<HeardTextResponse>;
  postFlag(payload: FlagPayload): Promise<FlagResponse>;
  markKnown(payload: MarkKnownPayload): Promise<MarkKnownResponse>;
  postEvents(batch: EventBatchPayload): Promise<PushResponse>;
  postReviewRate(payload: ReviewRatePayload): Promise<ReviewRateResponse>;
}

// ── Stores ───────────────────────────────────────────────────────────────

export interface QueueStore {
  put(event: QueuedEvent): Promise<void>;
  getAll(): Promise<QueuedEvent[]>;
  delete(id: string): Promise<void>;
  count(): Promise<number>;
  claimLegacy(account: string): Promise<number>;
}

function eventOwner(event: QueuedEvent): string | undefined {
  if (event.account) return event.account;
  if (
    event.kind === "netflixImport" ||
    event.kind === "targetFeedback" ||
    event.kind === "flaggedWords"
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
 * In-memory fallback with the same keyed writes as IndexedDB.
 */
export class MemoryQueueStore implements QueueStore {
  private map = new Map<string, QueuedEvent>();

  async put(event: QueuedEvent): Promise<void> {
    if (event.kind === "netflixImport" && this.map.has(event.id)) return;
    this.map.set(event.id, event);
  }
  async claimLegacy(account: string): Promise<number> {
    let claimed = 0;
    for (const [id, event] of this.map) {
      if (eventOwner(event)) continue;
      this.map.set(id, { ...event, account });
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
  async claimLegacy(account: string): Promise<number> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const request = tx.objectStore(STORE_NAME).openCursor();
      let claimed = 0;
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const event = cursor.value as QueuedEvent;
        if (!eventOwner(event)) {
          cursor.update({ ...event, account });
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
}

export class OfflineQueue {
  private draining = false;
  private drainRequested = false;

  constructor(
    private readonly store: QueueStore,
    private readonly account?: () => string | null,
  ) {}

  currentOwner(): string | null {
    return this.account?.() ?? null;
  }

  async enqueue<K extends QueuedEventKind>(
    kind: K,
    payload: QueuePayloadMap[K],
    options: { id?: string; ts?: number; owner?: string | null } = {},
  ): Promise<QueuedEvent> {
    const owner =
      options.owner === undefined ? this.currentOwner() : options.owner;
    if (this.account && !owner)
      throw new Error("Sign in before saving activity");
    const event = {
      ...(owner ? { account: owner } : {}),
      id: options.id ?? randomId(),
      ts: options.ts ?? Date.now(),
      kind,
      payload,
    } as QueuedEvent;
    await this.store.put(event); // put-by-id: re-enqueueing the same id dedupes
    return event;
  }

  async pendingNetflixImports(account: string): Promise<Set<string>> {
    const pending = new Set<string>();
    for (const event of await this.store.getAll()) {
      if (event.kind === "netflixImport" && event.payload.account === account)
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
    for (const event of await this.store.getAll()) {
      if (event.kind !== "targetFeedback" || event.payload.account !== account)
        continue;
      for (const raw of event.payload.actions) {
        if (!raw || typeof raw !== "object") continue;
        const action = raw as Record<string, unknown>;
        if (action.lang !== lang || typeof action.lemma !== "string") continue;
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
    const owner = this.account();
    return (await this.store.getAll()).filter(
      (event) => owner && eventOwner(event) === owner,
    ).length;
  }

  async recoverableCount(): Promise<number> {
    return (await this.store.getAll()).filter((event) => !eventOwner(event))
      .length;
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
    return this.store.claimLegacy(expectedAccount);
  }

  /**
   * Preserved events with unknown ownership or belonging to another account.
   */
  async retainedCount(): Promise<number> {
    return (await this.store.count()) - (await this.count());
  }

  /**
   * Post queued events oldest-first. Stops on the first failure (network or
   * server) leaving the failed event and everything after it queued for the
   * next drain. A concurrent caller asks the active drain to check for newly
   * queued events, then returns without posting the same batch twice.
   */
  async drain(
    cloudApi: EventPoster,
    daemonApi: EventPoster,
  ): Promise<DrainResult> {
    if (this.draining) {
      this.drainRequested = true;
      return { posted: 0, remaining: await this.count() };
    }
    this.draining = true;
    try {
      const owner = this.currentOwner();
      const post = () => this.postPending(cloudApi, daemonApi, owner);
      // Other tabs can read the same row before its first post completes.
      // Re-read the store inside the lock; the browser also releases it if
      // the tab closes. Memory stores belong to one realm.
      const locks =
        this.store instanceof IndexedDbQueueStore
          ? globalThis.navigator?.locks
          : undefined;
      let total = 0;
      for (;;) {
        this.drainRequested = false;
        const result = await (locks
          ? locks.request(`${DB_NAME}:${STORE_NAME}`, post)
          : post());
        total += result.posted;
        if (!this.drainRequested || result.interrupted)
          return { posted: total, remaining: result.remaining };
      }
    } finally {
      this.draining = false;
    }
  }

  private async postPending(
    cloudApi: EventPoster,
    daemonApi: EventPoster,
    initialOwner: string | null,
  ): Promise<DrainResult & { interrupted: boolean }> {
    const events = await this.store.getAll();
    let posted = 0;
    let interrupted = false;
    for (const event of events) {
      // Legacy unowned events are retained but never attributed to a new
      // user.
      if (this.currentOwner() !== initialOwner) {
        interrupted = true;
        break;
      }
      if (this.account && (!initialOwner || eventOwner(event) !== initialOwner))
        continue;
      if (this.account) {
        try {
          if (accountSubject(cloudApi.token) !== eventOwner(event)) continue;
        } catch {
          continue;
        }
      }
      // A mobile/web host cannot deliver a legacy daemon event. Retain it
      // for desktop without blocking cloud-bound activity behind it.
      if (
        (event.kind === "heard" || event.kind === "flag") &&
        daemonApi.hasBaseUrl === false
      )
        continue;
      if (event.kind === "netflixImport") {
        try {
          if (importAccount(cloudApi.token ?? "") !== event.payload.account)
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
        await postEvent(cloudApi, daemonApi, event);
      } catch {
        interrupted = true;
        break;
      }
      await this.store.delete(event.id);
      posted += 1;
    }
    return { posted, remaining: await this.count(), interrupted };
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

async function postEvent(
  cloudApi: EventPoster,
  daemonApi: EventPoster,
  event: QueuedEvent,
): Promise<void> {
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
      await daemonApi.postHeard(event.payload);
      return;
    case "heardText":
      await cloudApi.postHeardText(event.payload);
      return;
    case "flag":
      await daemonApi.postFlag(event.payload);
      return;
    case "markKnown":
      await cloudApi.markKnown(event.payload);
      return;
    case "session":
      await cloudApi.postEvents({ sessions: [wholeMs(event.payload)] });
      return;
    case "review":
      await cloudApi.postReviewRate(event.payload);
      return;
  }
}
