import type { EventPoster } from "./offlineQueue";
import type {
  EventBatchPayload,
  FlagPayload,
  HeardPayload,
  HeardTextPayload,
  MarkKnownPayload,
  ReviewRatePayload,
} from "./types";

interface PostedRecord {
  kind: "heard" | "heardText" | "flag" | "markKnown" | "session" | "review";
  payload: unknown;
}

function stubPoster(failWhen: (rec: PostedRecord) => boolean = () => false) {
  const posted: PostedRecord[] = [];
  const attempt = async (kind: PostedRecord["kind"], payload: unknown) => {
    const rec = { kind, payload };
    if (failWhen(rec)) throw new TypeError("fetch failed (network)");
    posted.push(rec);
  };
  const poster: EventPoster = {
    postHeard: async (p: HeardPayload) => {
      await attempt("heard", p);
      return { lemmas: 0 };
    },
    postHeardText: async (p: HeardTextPayload) => {
      await attempt("heardText", p);
      return { lemmas: 0 };
    },
    postFlag: async (p: FlagPayload) => {
      await attempt("flag", p);
      return { flagged: [] };
    },
    markKnown: async (p: MarkKnownPayload) => {
      await attempt("markKnown", p);
      return { ok: true };
    },
    postEvents: async (b: EventBatchPayload) => {
      await attempt("session", b);
      return { stored: b.sessions?.length ?? 0, maxSeq: 1 };
    },
    postReviewRate: async (p: ReviewRatePayload) => {
      await attempt("review", p);
      return { stored: 2, maxSeq: 1 };
    },
  };
  return { poster, posted };
}

const heard = (lineId: number): HeardPayload => ({
  episodeId: "ep1",
  lineId,
  mediaTimeMs: lineId * 1000,
});
const flag = (lineId: number): FlagPayload => ({ episodeId: "ep1", lineId });
const known: MarkKnownPayload = { lang: "ja", lemma: "屋根裏" };
const rate: ReviewRatePayload = {
  review: {
    id: "rev-1",
    lang: "es",
    lemma: "llevar",
    senseKey: "carry",
    gloss: "to carry",
    direction: "comprehension",
    rating: 3,
    selection: "urgency",
    occurredAtMs: 100,
    createdAtMs: 100,
  },
  encounter: {
    id: "enc-1",
    lang: "es",
    surface: "llevar",
    reading: null,
    pos: null,
    source: "review:session",
    encounterContext: "review_comprehension",
    gloss: "to carry",
    occurredAtMs: 100,
    createdAtMs: 100,
  },
};

export { stubPoster, heard, flag, known, rate, type PostedRecord };
