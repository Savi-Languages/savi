// Where SV-21's timezone correctness is actually proven.
//
// The server deliberately does no calendar arithmetic, so every way a "day"
// can go wrong has to be caught here. Node ships full ICU, so these run
// against the real tz database rather than a stub.

import { describe, expect, it } from "vitest";
import {
  currentStreak,
  foldToLocalDays,
  foldToLocalHours,
  localDayOf,
  localDaysBetween,
  startOfLocalDay,
  totalOf,
  type EngagementBucket,
} from "./localDays";

const BA = "America/Argentina/Buenos_Aires"; // −03:00, no DST
const KOLKATA = "Asia/Kolkata"; // +05:30 — the half-hour case
const NY = "America/New_York"; // DST both ways
const KATHMANDU = "Asia/Kathmandu"; // +05:45 — the quarter-hour case

it.each([
  ["2026-03-09T04:00Z", "2026-03-08T05:00Z"],
  ["2026-11-02T05:00Z", "2026-11-01T04:00Z"],
])("steps back one calendar day across DST from %s", (next, before) => {
  const midnight = Date.parse(next);
  expect(startOfLocalDay(midnight, NY, -1)).toBe(Date.parse(before));
  expect(startOfLocalDay(Date.parse(before), NY, 1)).toBe(midnight);
});

function bucket(bucketStartMs: number, engagedMs = 60_000): EngagementBucket {
  return { bucketStartMs, kind: "watch", engagedMs };
}

describe("localDayOf", () => {
  it("puts a late-evening session on the right local day west of UTC", () => {
    // 2026-07-26T01:30Z is still the 25th in Buenos Aires. Getting this wrong
    // is the exact bug that makes a streak look broken.
    const instant = Date.parse("2026-07-26T01:30:00Z");
    expect(localDayOf(instant, BA)).toBe("2026-07-25");
    expect(localDayOf(instant, "UTC")).toBe("2026-07-26");
  });

  it("puts a pre-dawn UTC session on the next local day east of UTC", () => {
    const instant = Date.parse("2026-07-25T19:00:00Z");
    expect(localDayOf(instant, KOLKATA)).toBe("2026-07-26"); // 00:30 next day
    expect(localDayOf(instant, "UTC")).toBe("2026-07-25");
  });
});

describe("startOfLocalDay", () => {
  it.each([
    ["America/Santiago", "2026-09-06", "2026-09-06T04:00Z", 23],
    ["Asia/Amman", "2021-10-29", "2021-10-28T21:00Z", 25],
    ["Australia/Lord_Howe", "2026-10-04", "2026-10-03T13:30Z", 23.5],
  ] as const)("finds the start of the date in %s", (zone, day, at, h) => {
    const start = startOfLocalDay(Date.parse(day + "T12:00Z"), zone);
    expect(start).toBe(Date.parse(at));
    expect(localDayOf(start - 1, zone)).not.toBe(day);
    expect(localDayOf(start, zone)).toBe(day);
    const end = startOfLocalDay(start, zone, 1);
    expect(end - start).toBe(h * 3_600_000);
    expect(startOfLocalDay(end, zone, -1)).toBe(start);
    expect(localDaysBetween(start, end, zone)).toEqual([day]);
  });

  it("lands on a 15-minute boundary for every real offset", () => {
    // This is why the server's bucket grain is 15 minutes: a local midnight
    // must coincide exactly with a bucket edge, or days would split buckets.
    const probe = Date.parse("2026-07-26T12:00:00Z");
    for (const tz of [BA, KOLKATA, NY, KATHMANDU, "UTC", "Pacific/Chatham"]) {
      const midnight = startOfLocalDay(probe, tz);
      expect(midnight % 900_000).toBe(0);
      expect(localDayOf(midnight, tz)).toBe(localDayOf(probe, tz));
    }
  });

  it("handles the half-hour and quarter-hour zones exactly", () => {
    const probe = Date.parse("2026-07-26T12:00:00Z");
    expect(new Date(startOfLocalDay(probe, KOLKATA)).toISOString()).toBe(
      "2026-07-25T18:30:00.000Z",
    );
    expect(new Date(startOfLocalDay(probe, KATHMANDU)).toISOString()).toBe(
      "2026-07-25T18:15:00.000Z",
    );
  });

  it("is correct on both sides of a DST transition", () => {
    // Spring forward: 2026-03-08 in New York is a 23-hour day.
    const before = startOfLocalDay(Date.parse("2026-03-07T18:00:00Z"), NY);
    const after = startOfLocalDay(Date.parse("2026-03-09T18:00:00Z"), NY);
    expect(localDayOf(before, NY)).toBe("2026-03-07");
    expect(localDayOf(after, NY)).toBe("2026-03-09");
    // EST (−05:00) → EDT (−04:00): the two midnights are 47 h apart, not 48.
    expect(after - before).toBe(47 * 3_600_000);
  });
});

describe("localDaysBetween", () => {
  it("enumerates a plain week without gaps or repeats", () => {
    const from = startOfLocalDay(Date.parse("2026-07-20T12:00:00Z"), BA);
    const to = startOfLocalDay(Date.parse("2026-07-27T12:00:00Z"), BA);
    expect(localDaysBetween(from, to, BA)).toEqual([
      "2026-07-20",
      "2026-07-21",
      "2026-07-22",
      "2026-07-23",
      "2026-07-24",
      "2026-07-25",
      "2026-07-26",
    ]);
  });

  it("survives a 23-hour day (spring forward)", () => {
    // A fixed 24 h step would skip or repeat a day here — this is why the
    // walker steps 26 h and re-snaps to local midnight.
    const from = startOfLocalDay(Date.parse("2026-03-06T18:00:00Z"), NY);
    const to = startOfLocalDay(Date.parse("2026-03-11T18:00:00Z"), NY);
    expect(localDaysBetween(from, to, NY)).toEqual([
      "2026-03-06",
      "2026-03-07",
      "2026-03-08", // the 23-hour day
      "2026-03-09",
      "2026-03-10",
    ]);
  });

  it("survives a 25-hour day (fall back)", () => {
    const from = startOfLocalDay(Date.parse("2026-10-30T18:00:00Z"), NY);
    const to = startOfLocalDay(Date.parse("2026-11-04T18:00:00Z"), NY);
    expect(localDaysBetween(from, to, NY)).toEqual([
      "2026-10-30",
      "2026-10-31",
      "2026-11-01", // the 25-hour day
      "2026-11-02",
      "2026-11-03",
    ]);
  });

  it("returns nothing for an empty or inverted range", () => {
    const t = Date.parse("2026-07-26T12:00:00Z");
    expect(localDaysBetween(t, t, BA)).toEqual([]);
    expect(localDaysBetween(t, t - 1, BA)).toEqual([]);
  });
});

describe("foldToLocalDays", () => {
  it("groups buckets into local days and sums by kind", () => {
    const buckets: EngagementBucket[] = [
      {
        bucketStartMs: Date.parse("2026-07-25T14:00:00Z"),
        kind: "watch",
        engagedMs: 600_000,
      },
      {
        bucketStartMs: Date.parse("2026-07-25T14:15:00Z"),
        kind: "listen",
        engagedMs: 300_000,
      },
      {
        bucketStartMs: Date.parse("2026-07-26T14:00:00Z"),
        kind: "watch",
        engagedMs: 120_000,
      },
    ];
    const days = foldToLocalDays(buckets, { timeZone: BA });

    expect(days.map((d) => d.day)).toEqual(["2026-07-25", "2026-07-26"]);
    expect(days[0].byKind.watchMs).toBe(600_000);
    expect(days[0].byKind.listenMs).toBe(300_000);
    expect(days[0].totalMs).toBe(900_000);
    expect(days[1].byKind.watchMs).toBe(120_000);
  });

  it("assigns a late-night session to the day the user experienced", () => {
    // 22:30 in Buenos Aires is already tomorrow in UTC. Under UTC days this
    // session would land on the wrong side of midnight.
    const late = Date.parse("2026-07-26T01:30:00Z");
    expect(foldToLocalDays([bucket(late)], { timeZone: BA })[0].day).toBe(
      "2026-07-25",
    );
    expect(foldToLocalDays([bucket(late)], { timeZone: "UTC" })[0].day).toBe(
      "2026-07-26",
    );
  });

  it("zero-fills the window so charts need no gap handling", () => {
    const from = startOfLocalDay(Date.parse("2026-07-20T12:00:00Z"), BA);
    const to = startOfLocalDay(Date.parse("2026-07-25T12:00:00Z"), BA);
    const days = foldToLocalDays([bucket(Date.parse("2026-07-22T15:00:00Z"))], {
      timeZone: BA,
      fillFrom: from,
      fillTo: to,
    });

    expect(days.map((d) => d.day)).toEqual([
      "2026-07-20",
      "2026-07-21",
      "2026-07-22",
      "2026-07-23",
      "2026-07-24",
    ]);
    expect(days.filter((d) => d.totalMs > 0)).toHaveLength(1);
    expect(days[0].totalMs).toBe(0);
  });

  it("skips zero and negative buckets", () => {
    const t = Date.parse("2026-07-26T12:00:00Z");
    expect(foldToLocalDays([bucket(t, 0), bucket(t + 900_000, -5)])).toEqual(
      [],
    );
  });

  it("keeps history put after a relocation in `captured` mode", () => {
    // THE reason tz_offset_min is stored on every session. Same instant, and
    // the viewer has since moved to Tokyo (+09:00): under the viewer's current
    // zone it reads as the 26th, but they actually studied it on the evening
    // of the 25th in Buenos Aires.
    const instant = Date.parse("2026-07-26T01:30:00Z");
    const buckets = [bucket(instant)];

    const asIfHereNow = foldToLocalDays(buckets, {
      timeZone: "Asia/Tokyo",
      mode: "current",
    });
    expect(asIfHereNow[0].day).toBe("2026-07-26");

    const asExperienced = foldToLocalDays(buckets, {
      timeZone: "Asia/Tokyo",
      mode: "captured",
      offsetsByBucket: new Map([[instant, -180]]), // Buenos Aires
    });
    expect(asExperienced[0].day).toBe("2026-07-25");
  });

  it(
    "falls back to the viewer's zone when " + "a bucket has no recorded offset",
    () => {
      // Rows written before tz_offset_min existed, or a client that omitted it.
      const instant = Date.parse("2026-07-26T01:30:00Z");
      const days = foldToLocalDays([bucket(instant)], {
        timeZone: BA,
        mode: "captured",
        offsetsByBucket: new Map(),
      });
      expect(days[0].day).toBe("2026-07-25");
    },
  );

  it("handles a half-hour capture offset", () => {
    const instant = Date.parse("2026-07-25T18:45:00Z");
    const days = foldToLocalDays([bucket(instant)], {
      mode: "captured",
      offsetsByBucket: new Map([[instant, 330]]), // +05:30
    });
    expect(days[0].day).toBe("2026-07-26"); // 00:15 local
  });
});

describe("currentStreak", () => {
  const day = (d: string, ms: number) => ({
    day: d,
    byKind: {
      flashcardMs: 0,
      chatMs: 0,
      watchMs: ms,
      relistenMs: 0,
      listenMs: 0,
      ambientMs: 0,
    },
    totalMs: ms,
  });

  it("counts back through consecutive active days", () => {
    const days = [
      day("2026-07-22", 60_000),
      day("2026-07-23", 0),
      day("2026-07-24", 60_000),
      day("2026-07-25", 60_000),
      day("2026-07-26", 60_000),
    ];
    expect(currentStreak(days, "2026-07-26")).toBe(3);
  });

  it("is zero when today is empty — no silent grace day", () => {
    const days = [day("2026-07-25", 60_000), day("2026-07-26", 0)];
    expect(currentStreak(days, "2026-07-26")).toBe(0);
  });

  it("crosses a month boundary", () => {
    const days = [
      day("2026-07-30", 60_000),
      day("2026-07-31", 60_000),
      day("2026-08-01", 60_000),
    ];
    expect(currentStreak(days, "2026-08-01")).toBe(3);
  });
});

describe("totalOf", () => {
  it("sums every kind", () => {
    expect(
      // Powers of two, so a kind the sum forgets is identifiable from the
      // number rather than just wrong.
      totalOf({
        flashcardMs: 1,
        chatMs: 32,
        watchMs: 2,
        relistenMs: 4,
        listenMs: 8,
        ambientMs: 16,
      }),
    ).toBe(63);
  });
});

describe("foldToLocalHours", () => {
  const HOUR = 3_600_000;
  const BA = "America/Argentina/Buenos_Aires"; // −03:00, no DST

  it("places buckets in the local hour they happened, not the UTC one", () => {
    // The whole point: Buenos Aires is UTC−3, so 00:30 UTC is 21:30 the
    // previous local day, and 15:00 UTC is local noon.
    const dayStart = startOfLocalDay(Date.parse("2026-07-20T18:00:00Z"), BA);
    const hours = foldToLocalHours(
      [
        {
          bucketStartMs: dayStart + 12 * HOUR,
          kind: "watch",
          engagedMs: 900_000,
        },
        {
          bucketStartMs: dayStart + 12 * HOUR + 900_000,
          kind: "watch",
          engagedMs: 900_000,
        },
        {
          bucketStartMs: dayStart + 21 * HOUR,
          kind: "flashcard",
          engagedMs: 600_000,
        },
      ],
      dayStart,
      dayStart + 24 * HOUR,
    );

    expect(hours).toHaveLength(24);
    expect(hours[12].totalMs).toBe(1_800_000);
    expect(hours[12].byKind.watchMs).toBe(1_800_000);
    expect(hours[21].byKind.flashcardMs).toBe(600_000);
    expect(hours.reduce((n, h) => n + h.totalMs, 0)).toBe(2_400_000);
  });

  it("drops buckets outside the day rather than folding them in", () => {
    const dayStart = startOfLocalDay(Date.parse("2026-07-20T18:00:00Z"), BA);
    const hours = foldToLocalHours(
      [
        { bucketStartMs: dayStart - HOUR, kind: "watch", engagedMs: 900_000 },
        {
          bucketStartMs: dayStart + 25 * HOUR,
          kind: "watch",
          engagedMs: 900_000,
        },
      ],
      dayStart,
      dayStart + 24 * HOUR,
    );
    expect(hours.reduce((n, h) => n + h.totalMs, 0)).toBe(0);
  });

  it("always returns 24 slots, so an empty day still draws an axis", () => {
    const start = startOfLocalDay(Date.now(), BA);
    const hours = foldToLocalHours([], start, start + 24 * HOUR);
    expect(hours).toHaveLength(24);
    expect(hours.every((h) => h.totalMs === 0)).toBe(true);
  });

  it("keeps the 25th hour of a fall-back day instead of dropping it", () => {
    // 2026-11-01 in New York is 25 hours long. Its final local hour sits 24
    // hours after the day began, which a fixed 24-slot fold would discard,
    // losing an hour of someone's day. Membership is decided by the day's real
    // end, so it is admitted and merged into the last bar.
    const dayStart = startOfLocalDay(
      Date.parse("2026-11-01T16:00:00Z"),
      "America/New_York",
    );
    const dayEnd = startOfLocalDay(dayStart + 26 * HOUR, "America/New_York");
    expect(dayEnd - dayStart).toBe(25 * HOUR);

    const hours = foldToLocalHours(
      [
        {
          bucketStartMs: dayStart + 24 * HOUR,
          kind: "listen",
          engagedMs: 600_000,
        },
      ],
      dayStart,
      dayEnd,
    );
    expect(hours).toHaveLength(24);
    expect(hours[23].totalMs).toBe(600_000);
  });
});
