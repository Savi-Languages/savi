import { accountSubject } from "./accountSubject";
import { importAccount } from "./netflixImport";
import { targetLanguage } from "./targets";
import type { HeardTextPayload } from "./types";
import {
  type QueueStore,
  eventOwner,
  IndexedDbQueueStore,
  DB_NAME,
  STORE_NAME,
} from "./queue/store";
import {
  type QueuedEventKind,
  type QueuePayloadMap,
  type QueuedEvent,
  type EventPoster,
  postEvent,
} from "./queue/events";
import type { DrainResult } from "./queue/drain";
export {
  type QueueStore,
  MemoryQueueStore,
  IndexedDbQueueStore,
  createQueueStore,
} from "./queue/store";
export {
  type QueuePayloadMap,
  type QueuedEventKind,
  type SurfaceEncounter,
  type QueuedEvent,
  type EventPoster,
} from "./queue/events";
export { type DrainResult, describeQueueDrain } from "./queue/drain";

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

type ActivityListener = (state: "pending" | "synced") => void;

function affectsCalendar(event: QueuedEvent) {
  if (event.kind === "session")
    return !event.payload.source?.startsWith("import:netflix:");
  return (
    event.kind === "vocabulary" &&
    event.payload.encounters.some((e) => e.source === "reader:read")
  );
}

export class OfflineQueue {
  private readonly activityListeners = new Set<ActivityListener>();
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
    if (affectsCalendar(event) && this.eligible(event))
      this.notifyActivity("pending");
    return event;
  }

  onActivityChanged(listener: ActivityListener) {
    this.activityListeners.add(listener);
    return () => {
      this.activityListeners.delete(listener);
    };
  }

  private notifyActivity(state: "pending" | "synced") {
    for (const listener of this.activityListeners) {
      try {
        listener(state);
      } catch {
        // A view cannot undo a durable write or block the next delivery.
      }
    }
  }

  /** Mark local days only. Retries may already be in the server totals. */
  async pendingActivityStarts(lang: string): Promise<number[]> {
    const owner = this.currentOwner();
    const scope = this.currentScope();
    const events = await this.store.getAll();
    if (owner !== this.currentOwner() || scope !== this.currentScope())
      throw Error("Account changed while reading activity");
    const starts = new Set<number>();
    for (const event of events) {
      if (!affectsCalendar(event) || !this.eligible(event)) continue;
      if (event.kind === "vocabulary") {
        if (owner && event.payload.account !== owner) continue;
        for (const e of event.payload.encounters) {
          if (
            e.source === "reader:read" &&
            (!lang || e.lang === lang) &&
            Number.isFinite(new Date(e.occurredAtMs).getTime())
          )
            starts.add(e.occurredAtMs);
        }
        continue;
      }
      if (event.kind !== "session") continue;
      const { lang: language, startedAtMs, engagedMs } = event.payload;
      if (lang && lang !== language) continue;
      if (!Number.isFinite(engagedMs) || Math.round(engagedMs) <= 0) continue;
      const start = Math.round(startedAtMs);
      if (Number.isFinite(new Date(start).getTime())) starts.add(start);
    }
    return [...starts];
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
   * Conflicts stay queued without blocking unrelated events.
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
    let activitySynced = false;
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
        const blockedCards = new Set<string>();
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
            // Later ratings must never overtake a rejected one on this card.
            if (
              event.kind === "episodeGrade" &&
              blockedCards.has(event.payload.itemId)
            )
              continue;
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
                event.kind === "episodeGrade" &&
                error &&
                typeof error === "object" &&
                "status" in error &&
                (error.status === 404 || error.status === 409)
              ) {
                // Another client can remove a source or dismiss the card.
                // Keep the original payload and ID for a later retry.
                blockedCards.add(event.payload.itemId);
                continue;
              }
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
            if (affectsCalendar(event) && this.eligible(event))
              activitySynced = true;
          }
          const remaining = await this.count();
          if (!this.drainRequested || interrupted)
            return {
              posted,
              remaining,
              ...(blockedCards.size
                ? { gradeConflicts: blockedCards.size }
                : {}),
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
      if (activitySynced) this.notifyActivity("synced");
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
