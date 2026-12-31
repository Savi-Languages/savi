import { accountSubject } from "../accountSubject";
import { importAccount } from "../netflixImport";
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
} from "../types";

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
  episodeGrade: {
    itemId: string;
    actionId: string;
    rating: string;
    history?: { direction: "listening" | "reading" | "production"; at: number };
  };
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

export async function postEvent(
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
