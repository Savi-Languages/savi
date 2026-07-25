// Turning UTC buckets into local calendar days (SV-21).
//
// This is the ONLY place in the system that knows what a "day" is. The server
// stores epoch milliseconds, folds them into fixed 15-minute UTC buckets, and
// returns no date strings at all — because a fixed UTC offset cannot express
// DST, and putting a tzdata copy in the Rust binary means shipping data that
// goes stale between deploys. `Intl` gets all of that right from the
// platform's own tz database, for free.
//
// The 15-minute server grain is what makes the division lossless: every UTC
// offset in real-world use is a whole multiple of 15 minutes (+05:30 India,
// +05:45 Nepal, +12:45 Chatham, −03:00 Argentina), so a local midnight always
// falls exactly on a bucket boundary.

import type { ActivityKind } from "./engagementClock";

/** One `(bucket, kind)` total as the cloud returns it. */
export interface EngagementBucket {
  bucketStartMs: number;
  kind: ActivityKind;
  engagedMs: number;
}

/** Engaged milliseconds per kind. Mirrors savi-core's `EngagementByKind`. */
export interface EngagementByKind {
  flashcardMs: number;
  watchMs: number;
  relistenMs: number;
  listenMs: number;
  ambientMs: number;
}

export interface SourceTotal {
  source: string;
  kind: ActivityKind;
  engagedMs: number;
}

/** `GET /v2/stats/engagement`. */
export interface EngagementReport {
  buckets: EngagementBucket[];
  bucketMs: number;
  totals: EngagementByKind;
  topSources: SourceTotal[];
}

/** One local calendar day of engaged time. */
export interface LocalDay {
  /** `YYYY-MM-DD` in the chosen timezone. */
  day: string;
  byKind: EngagementByKind;
  totalMs: number;
}

export const ZERO_BY_KIND: Readonly<EngagementByKind> = Object.freeze({
  flashcardMs: 0,
  watchMs: 0,
  relistenMs: 0,
  listenMs: 0,
  ambientMs: 0,
});

/** Kind → the `EngagementByKind` field it accumulates into. Explicit rather
 *  than templated, so adding a sixth kind is a TypeScript error here. */
const FIELD: Record<ActivityKind, keyof EngagementByKind> = {
  flashcard: "flashcardMs",
  watch: "watchMs",
  relisten: "relistenMs",
  listen: "listenMs",
  ambient: "ambientMs",
};

/** The depth ladder, shallowest last — the canonical order for stacking a
 *  chart or reading a legend. */
export const KIND_ORDER: readonly ActivityKind[] = [
  "flashcard",
  "watch",
  "relisten",
  "listen",
  "ambient",
];

/** The viewer's own IANA zone, e.g. "America/Argentina/Buenos_Aires". */
export function currentTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

// `en-CA` formats as YYYY-MM-DD, which sorts lexicographically — so day keys
// can be compared and ordered as plain strings. Formatters are expensive to
// build and are reused across every bucket in a report.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** The `YYYY-MM-DD` an instant falls on, in `timeZone`. */
export function localDayOf(instantMs: number, timeZone: string): string {
  return formatterFor(timeZone).format(new Date(instantMs));
}

/** Local midnight (as a UTC instant) starting the day `instantMs` falls in. */
export function startOfLocalDay(instantMs: number, timeZone: string): number {
  const day = localDayOf(instantMs, timeZone);
  // Walk back from a UTC-midnight guess by the zone's offset AT that moment,
  // then correct — offsets change (DST), so a single arithmetic guess is not
  // enough. Two passes converge for every real zone.
  let guess = Date.parse(`${day}T00:00:00Z`);
  for (let i = 0; i < 2; i++) {
    const offsetMs = offsetAt(guess, timeZone);
    guess = Date.parse(`${day}T00:00:00Z`) - offsetMs;
  }
  return guess;
}

/** A zone's UTC offset in ms at a given instant (positive = east of UTC). */
function offsetAt(instantMs: number, timeZone: string): number {
  // Format the instant as if it were UTC-naive local wall time, then diff.
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(dtf.formatToParts(new Date(instantMs)).map((p) => [p.type, p.value]));
  // `hour: "2-digit"` with hour12:false yields "24" at midnight in some
  // engines; normalize so Date.UTC doesn't roll the day forward.
  const hour = parts.hour === "24" ? "00" : parts.hour;
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

/**
 * How to decide which local day a bucket belongs to.
 *
 * - `"current"` — the viewer's zone right now. Simple, but relocating
 *   retroactively re-buckets every past day, which can silently break or
 *   invent a streak.
 * - `"captured"` — the zone the user was actually in at the time, using the
 *   `tzOffsetMin` stored on each session. History stays put when they move.
 *
 * The server can only offer `"captured"` because the offset was recorded at
 * capture time; it cannot be reconstructed after the fact.
 */
export type DayAttribution = "current" | "captured";

export interface FoldOptions {
  /** IANA zone. Defaults to the viewer's. Only used for `"current"`. */
  timeZone?: string;
  mode?: DayAttribution;
  /** Emit every day in `[fromMs, toMs)` including empty ones, so a chart needs
   *  no gap-filling and a streak scan is trivial. */
  fillFrom?: number;
  fillTo?: number;
}

/**
 * Fold UTC buckets into local calendar days.
 *
 * In `"captured"` mode each bucket is placed using the offset recorded with
 * it; supply `offsetsByBucket` from the session rows. Buckets with no recorded
 * offset fall back to the viewer's zone.
 */
export function foldToLocalDays(
  buckets: EngagementBucket[],
  options: FoldOptions & { offsetsByBucket?: Map<number, number> } = {},
): LocalDay[] {
  const timeZone = options.timeZone ?? currentTimeZone();
  const mode = options.mode ?? "current";
  const byDay = new Map<string, EngagementByKind>();

  const add = (day: string, kind: ActivityKind, ms: number): void => {
    let acc = byDay.get(day);
    if (!acc) {
      acc = { ...ZERO_BY_KIND };
      byDay.set(day, acc);
    }
    acc[FIELD[kind]] += ms;
  };

  for (const b of buckets) {
    if (b.engagedMs <= 0) continue;
    const offsetMin = options.offsetsByBucket?.get(b.bucketStartMs);
    const day =
      mode === "captured" && offsetMin !== undefined
        ? // Shift into the capture-time zone and read the date off the shifted
          // instant as if it were UTC — no IANA lookup needed, because the
          // offset that applied is already known.
          new Date(b.bucketStartMs + offsetMin * 60_000).toISOString().slice(0, 10)
        : localDayOf(b.bucketStartMs, timeZone);
    add(day, b.kind, b.engagedMs);
  }

  if (options.fillFrom !== undefined && options.fillTo !== undefined) {
    for (const day of localDaysBetween(options.fillFrom, options.fillTo, timeZone)) {
      if (!byDay.has(day)) byDay.set(day, { ...ZERO_BY_KIND });
    }
  }

  return [...byDay.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([day, byKind]) => ({ day, byKind, totalMs: totalOf(byKind) }));
}

/** Every `YYYY-MM-DD` touched by `[fromMs, toMs)`, in order. */
export function localDaysBetween(fromMs: number, toMs: number, timeZone: string): string[] {
  const days: string[] = [];
  if (toMs <= fromMs) return days;
  let cursor = startOfLocalDay(fromMs, timeZone);
  // Step by 26 h then re-snap: a DST day is 23 or 25 hours long, so a fixed
  // 24 h step would eventually skip or repeat a day.
  let guard = 0;
  while (cursor < toMs && guard++ < 1_000) {
    days.push(localDayOf(cursor, timeZone));
    cursor = startOfLocalDay(cursor + 26 * 3_600_000, timeZone);
  }
  return days;
}

export function totalOf(byKind: EngagementByKind): number {
  return (
    byKind.flashcardMs + byKind.watchMs + byKind.relistenMs + byKind.listenMs + byKind.ambientMs
  );
}

/** Consecutive days ending today (inclusive) with any engaged time. */
export function currentStreak(days: LocalDay[], today: string): number {
  const active = new Set(days.filter((d) => d.totalMs > 0).map((d) => d.day));
  if (!active.has(today)) return 0;
  let streak = 0;
  // Walk backwards through calendar dates. Pure string/Date arithmetic on the
  // date itself — no timezone involved, since the day keys are already local.
  const cursor = new Date(`${today}T00:00:00Z`);
  while (active.has(cursor.toISOString().slice(0, 10))) {
    streak++;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return streak;
}
