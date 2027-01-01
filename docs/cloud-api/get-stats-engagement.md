# `GET /v2/stats/engagement`

> New here? See the [concepts primer](../README.md).

> Engaged learning time for the authenticated user, folded into fixed **UTC** buckets and totalled by activity kind. The Level-2 read over the [`engagement_sessions`](../database/engagement_sessions.md) stream (SV-21).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/engagement.rs::get_stats_engagement`

## ⚠️ This endpoint knows nothing about calendars

It accepts a half-open window of **UTC instants** and answers with **UTC buckets**. It never accepts a timezone, never performs calendar arithmetic, and never returns a date string. Cutting local days out of the buckets is the **client's** job — `packages/ui/src/lib/localDays.ts` does it with `Intl` and a real IANA zone.

That split is deliberate. A fixed UTC offset (`-180`) cannot express DST, so any window spanning a transition would bucket the earlier days wrong; and resolving a real zone server-side would mean shipping a tzdata copy inside the binary that silently goes stale between deploys. The platform's own tz database is always current and handles half-hour zones and historical rule changes for free.

## Request

Path params: none.

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `fromMs` | integer (i64) | **yes** | Window start, epoch ms (UTC). **Inclusive.** |
| `toMs` | integer (i64) | **yes** | Window end, epoch ms (UTC). **Exclusive.** Must be `> fromMs`, and the window may not exceed **730 days**. |
| `lang` | string | no | Language filter; omitted = every language. |
| `includeReading` | boolean | no | Set to `true` for the calendar. Available for `ja` or all languages on windows of up to 91 days starting at or after the Unix epoch. |
| `bucketMs` | integer (i64) | no | Bucket width; defaults to `900000` (15 minutes). Must be positive. |

**Why 15 minutes by default.** Every UTC offset in real-world use is a whole multiple of 15 minutes (+05:30 India, +05:45 Nepal, +12:45 Chatham, −03:00 Argentina), so a local midnight always falls exactly on a bucket boundary. That makes the client's day-cutting lossless for every zone. Pick a coarser `bucketMs` only if you know your consumer never cuts days.

The client computes `fromMs`/`toMs` from its **own local midnights** rather than asking for "the last 30 days" — "a day" is a client-side concept here.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Report body below. |
| `400 Bad Request` | `toMs <= fromMs`, a window over 730 days, or a non-positive `bucketMs`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `500 Internal Server Error` | Store failure. |

```json
{
  "buckets": [
    { "bucketStartMs": 1753189200000, "kind": "watch",  "engagedMs": 180000 },
    { "bucketStartMs": 1753189200000, "kind": "listen", "engagedMs": 90000 },
    { "bucketStartMs": 1753190100000, "kind": "watch",  "engagedMs": 30000 }
  ],
  "bucketMs": 900000,
  "totals": {
    "flashcardMs": 0,
    "watchMs": 210000,
    "relistenMs": 0,
    "listenMs": 90000,
    "ambientMs": 0
  },
  "topSources": [
    { "source": "watch:netflix:80209013", "kind": "watch",  "engagedMs": 210000 },
    { "source": "watch:netflix:80209013", "kind": "listen", "engagedMs": 90000 }
  ],
  "speech": {
    "flashcard": { "speakingMs": 0,      "spokenTokenCount": 0 },
    "watch":     { "speakingMs": 120000, "spokenTokenCount": 300 },
    "relisten":  { "speakingMs": 0,      "spokenTokenCount": 0 },
    "listen":    { "speakingMs": 0,      "spokenTokenCount": 0 },
    "ambient":   { "speakingMs": 0,      "spokenTokenCount": 0 }
  }
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `buckets` | array | One entry per `(bucketStartMs, kind)` pair with time in it. **Sparse** — empty buckets are absent, so the client zero-fills what it renders. Ordered by `(bucketStartMs, kind)`. |
| `bucketMs` | integer | The width actually used (echoes the request or the default). |
| `readingWordEncounters` | optional array | Each row contains `bucketStartMs` and `count` for a fixed 15-minute UTC bucket. An empty array means no recorded encounters. An absent field means the count is unavailable. |
| `totals` | `EngagementByKind` | Window totals per kind. Explicit fields, not a map, so a sixth kind is a compile error in every consumer rather than a silent zero. |
| `topSources` | array | Heaviest provenances, engaged-ms descending, capped at 20. Sessions with no `source` are omitted. |
| `speech` | `SpeechByKind` | **SV-30 measured WPM.** Per-kind sums of `speakingMs`/`spokenTokenCount` over sessions that carry them. Measured WPM for a kind filter = Σ tokens ÷ (Σ ms / 60000). Sessions without stats (all pre-SV-30 history) contribute nothing — **a zero sum means "no data", never 0 WPM**. Summed *after* the per-app reclassification below, so a drilled app's speech lands under `flashcard`, out of watch/relisten averages. |

Note in the example that **one episode appears twice**, as `watch` and as `listen`. That is correct and is the point of the split: the user watched it with the tab focused, then let it play while doing something else. `kind` is the *depth* axis, `source` the *method* axis.

## Behaviour

Reader records selected Japanese word encounters during visible reading.
The calendar counts the authenticated learner’s `reader:read` events in
the requested window. Retried IDs count once. Separate encounters with
the same word can each count. Listening, review and other sources stay
out of this count. Word text and book details stay out of the response.
These counts leave measured time and streak credit unchanged.
The additional query runs only when requested and supported. A failed
count query leaves the regular time report available.

- Reads sessions whose `startedAtMs` falls in `[fromMs, toMs)` and folds them via savi-core's `bucket_over` / `totals_over` / `top_sources_over`. Level 2 lives in savi-core so the daemon and the cloud cannot diverge — and so the fold is unit-testable without a database.
- **Pre-aggregated in the store.** Postgres `GROUP BY`s to `(bucket, kind, lang, source)` and returns a few hundred rows rather than every session, via `Store::sessions_rolled_up`. The folds above are unchanged and give identical answers: `bucket_over` attributes a session wholly to its `startedAtMs` bucket (it never splits one across buckets), and all four folds are sums keyed on subsets of that grain, so they cannot tell a group from the rows it replaces.
  - This is a **query** optimisation, not a materialised rollup table. Measured first (`crates/savi-core/tests/engagement_scale.rs`): 200k sessions fold in **21 ms**, so the projection was never the cost — transferring the rows was. A rollup table would have added a migration, incremental maintenance and staleness for no CPU saving.
  - `source` stays in the grain because of the per-app reclassification below: it happens at READ time, so collapsing two apps into one row would bake in a `kind` that is meant to stay re-derivable.
  - `bucketMs` therefore remains a free request parameter with no storage committed to it — which is what preserves the 15-minute invariant above for every real UTC offset.
- **Day attribution.** A session's whole `engagedMs` is credited to the bucket containing its `startedAtMs`, never split across a boundary. The 5-minute `MAX_SESSION_MS` cap bounds the resulting error at a local midnight to 5 minutes; proportional splitting is not worth the complexity.
- **Two readings of "what day was that?"** Each session also stores the device's `tzOffsetMin` at capture time, so a client can render either *"the local day where I am now"* or *"the local day where I was then"*. The second is only possible because the offset was recorded at capture — it cannot be reconstructed afterwards, which is why the column exists. `foldToLocalDays(..., { mode })` selects.
- **The 730-day ceiling** is the one unbounded-work surface here, so it is enforced rather than assumed of well-behaved clients.
- **Unrelated but worth knowing:** `exposureDays` on the words report predates this and still counts **UTC** days, so the two surfaces can disagree about a late-evening session west of UTC.

## Per-app reclassification

Sessions with `kind: "ambient"` whose `source` (`ambient:<bundleId>`) matches the user's `engagement.deliberateApps` setting are reported as **`flashcard`** instead — deliberate practice rather than background listening.

The OS tap hears an app; it cannot tell a drill from a playlist, so the user names the deliberate ones. The setting is a **comma-separated string** (the settings store decomposes values into typed scalar leaves and rejects arrays), matched case-insensitively as a **bundle-id prefix**, so `com.rosettastone` covers every app that vendor ships. The match also sees through the `maccatalyst.` wrapper an iPad app carries on Apple silicon (`maccatalyst.com.rosettastone.totale.companionhd` matches `com.rosettastone`) — 0.45.6.

**Thinking-gap bridging (0.45.6).** Drill apps go quiet while the learner thinks; the daemon closes an ambient run after a minute of silence, so the time between runs used to vanish. For deliberate apps only, gaps of **up to 10 minutes** between consecutive runs of the same app are credited as practice time — synthesized read-time rows (`kind: flashcard`, same `ambient:` provenance, no speech stats), folded like any others. Longer gaps are a separate sitting and stay uncredited. When the list is empty this path is skipped entirely and the read stays on the pre-aggregated rollup.

This is a read-time projection: stored events are never rewritten, so editing the list re-reads existing history rather than migrating it. `topSources` keeps the original `ambient:` provenance, which is how you can still see *which* app the time came from.

## Related

- [`engagement_sessions`](../database/engagement_sessions.md) — the table
- [`POST /v2/events`](post-events.md) — how sessions get here
- [`POST /v2/events/session`](../daemon-api/post-events-session.md) — the daemon-side write
- `packages/ui/src/lib/localDays.ts` — the only place local days are computed

## Netflix imported estimates (#44)

`importedDays: [{ date: "YYYY-MM-DD", estimatedMs: number }]` is an additive response field. Sessions whose source starts `import:netflix:` are excluded from measured `buckets`, `totals`, `speech`, and `topSources`. Their runtime is summed by the calendar date embedded in the import source. The import read spans one day of padding on either side, and is filtered to the `import:netflix:` prefix in the store (`Store::sessions_rolled_up_by_source_prefix`) so the padded window transfers only import groups, never the measured rollup a second time (SV-49); clients must trim `importedDays` by their displayed calendar-date range. Normal sessions remain filtered to the requested time window.

Daily charts show a separate muted "Imported (estimate)" series. Hourly activity, measured totals, processing-depth mix, and streaks never use these synthetic anchors. The selected historical timezone is recorded in each immutable session, while the source date remains the explicit Netflix calendar date.
