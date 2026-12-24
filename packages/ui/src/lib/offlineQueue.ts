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
  netflixImport: { account: string; sessions: EngagementSessionPayload[] };
  targetFeedback: { account: string; actions: unknown[] };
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

export type QueuedEvent = {
  [K in QueuedEventKind]: {
    id: string;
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
    this.map.set(event.id, event);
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
      this.dbPromise = new Promise((resolve, reject) => {
        const req = this.factory.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: "id" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () =>
          reject(req.error ?? new Error("indexedDB open failed"));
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
  private drainingOwner: string | null | undefined;
  private followUp = false;

  constructor(
    private readonly store: QueueStore,
    private readonly currentOwner?: () => string | null,
  ) {}

  // The desktop daemon drains its own outbox to the cloud. Playback
  // therefore needs the same enqueue-time owner as direct cloud events.
  private scoped(kind: QueuedEventKind): boolean {
    return (
      kind === "heard" ||
      kind === "flag" ||
      kind === "heardText" ||
      kind === "markKnown" ||
      kind === "session" ||
      kind === "review"
    );
  }

  async enqueue<K extends QueuedEventKind>(
    kind: K,
    payload: QueuePayloadMap[K],
    options: { id?: string; ts?: number } = {},
  ): Promise<QueuedEvent> {
    const owner = this.scoped(kind) ? this.currentOwner?.() : null;
    const event = {
      ...(owner ? { owner } : {}),
      id: options.id ?? randomId(),
      ts: options.ts ?? Date.now(),
      kind,
      payload,
    } as QueuedEvent;
    await this.store.put(event); // put-by-id: re-enqueueing the same id dedupes
    return event;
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

  private eligible(event: QueuedEvent): boolean {
    if (!this.scoped(event.kind)) return true;
    if (!this.currentOwner && !event.owner) return true;
    return !!event.owner && event.owner === this.currentOwner?.();
  }

  async count(): Promise<number> {
    if (!this.currentOwner) return this.store.count();
    return (await this.store.getAll()).filter((row) => this.eligible(row))
      .length;
  }

  /**
   * Post queued events oldest-first. Stops on the first failure (network or
   * server) leaving the failed event and everything after it queued for the
   * next drain. Single-flight: concurrent calls return without posting.
   */
  async drain(
    cloudApi: EventPoster,
    daemonApi: EventPoster,
  ): Promise<DrainResult> {
    if (this.draining) {
      if (this.currentOwner?.() !== this.drainingOwner) this.followUp = true;
      return { posted: 0, remaining: await this.count() };
    }
    this.draining = true;
    this.drainingOwner = this.currentOwner?.();
    try {
      const events = await this.store.getAll();
      let posted = 0;
      for (const event of events) {
        // Check every send, including after an earlier upload suspended.
        // Keep legacy rows locally if ownership cannot be established.
        if (!this.eligible(event)) continue;
        if (event.owner && (event.kind === "heard" || event.kind === "flag")) {
          // Daemon trust can lag behind a sign-in or fall back to LAN.
          // Retain the row until both clients identify the same account.
          try {
            if (
              accountSubject(daemonApi.token) !== accountSubject(cloudApi.token)
            )
              continue;
          } catch {
            continue;
          }
        }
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
          break;
        }
        await this.store.delete(event.id);
        posted += 1;
      }
      return { posted, remaining: await this.count() };
    } finally {
      this.draining = false;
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

async function postEvent(
  cloudApi: EventPoster,
  daemonApi: EventPoster,
  event: QueuedEvent,
): Promise<void> {
  switch (event.kind) {
    case "netflixImport":
      if (importAccount(cloudApi.token ?? "") !== event.payload.account)
        throw new Error("Import belongs to another account");
      await cloudApi.postEvents({ sessions: event.payload.sessions });
      break;
    case "targetFeedback":
      if (accountSubject(cloudApi.token) !== event.payload.account)
        throw new Error("Target feedback belongs to another account");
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
