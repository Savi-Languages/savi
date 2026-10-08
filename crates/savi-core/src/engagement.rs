//! Engaged learning time — the THIRD append-only source stream (SV-21).
//!
//! [`TokenEncounter`](crate::encounter::TokenEncounter) records *what* the user
//! met; [`LearningAction`](crate::encounter::LearningAction) records what they
//! *decided* about a word. Neither records *how long they were engaged*, and
//! neither can: an encounter is an instant, and a stretch of attentive
//! listening with no new vocabulary in it produces no events at all.
//!
//! [`EngagementSession`] closes that gap. One row = one contiguous block of
//! actively-engaged time at a single [`ActivityKind`]. The kind encodes
//! **processing depth** (watching subtitled video ≠ hearing it from another
//! tab); the `source` string keeps the *method* recoverable, so Level 2 can
//! report either axis.
//!
//! ## Time is UTC, always
//!
//! Every instant here is epoch milliseconds — absolute, zone-free, matching
//! `occurred_at_ms` on the other two streams. **No calendar arithmetic happens
//! in Rust and no date string is ever produced**: [`bucket_over`] folds into
//! fixed UTC buckets, and the client cuts local days from those with a real
//! IANA timezone. A fixed UTC offset cannot express DST, and bundling a tzdata
//! copy in the binary means shipping data that goes stale. Each session also
//! carries the device's `tz_offset_min` at capture time so history keeps its
//! original day attribution when the user relocates.
//!
//! ## Why sessions are chunked and never revised
//!
//! Ingest is idempotent on the client UUID (`ON CONFLICT DO NOTHING`), so a
//! re-send carrying a *larger* `engaged_ms` would be silently dropped and the
//! smallest partial would win. Growing a session in place would also violate
//! CLAUDE.md constraint #3. So the clock emits a fresh UUID every
//! [`MAX_SESSION_MS`]; Level 2 sums them.

use crate::event::now_ms;

/// Longest single session a client may emit. The clock flushes and reopens at
/// this bound, so a hard crash loses at most this much credit — and it caps the
/// error when a session straddles local midnight (§ the day-attribution rule:
/// a session's whole `engaged_ms` lands on the day of `started_at_ms`).
pub const MAX_SESSION_MS: i64 = 5 * 60_000;

/// Grace allowed when comparing `engaged_ms` against the wall span, absorbing
/// benign clock jitter between the monotonic accrual clock and the wall stamps.
const SPAN_GRACE_MS: i64 = 5_000;

/// How far in the future a `started_at_ms` may be before we treat the device
/// clock as broken and clamp it. Generous: a device can be legitimately a few
/// minutes fast.
const MAX_FUTURE_SKEW_MS: i64 = 24 * 60 * 60_000;

/// The default Level-2 bucket width: 15 minutes of UTC.
///
/// Chosen because **every** UTC offset in real-world use is a whole multiple of
/// 15 minutes (+05:30 India, +05:45 Nepal, +12:45 Chatham, −03:00 Argentina),
/// so any local midnight falls exactly on a bucket boundary. That lets the
/// client cut days for any timezone with zero loss, while the server stays
/// entirely calendar-free.
pub const DEFAULT_BUCKET_MS: i64 = 15 * 60_000;

/// What the user was doing — and therefore how deeply they were processing the
/// language. Canonical strings are snake_case across JSON, SQLite, Postgres,
/// and the TS mirror (like [`ActionKind`](crate::encounter::ActionKind)).
///
/// The ordering of the variants is the *depth ladder*, shallowest last.
#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    serde::Serialize,
    serde::Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum ActivityKind {
    /// Deliberate retrieval practice — an SRS card session. Lowest immersion,
    /// deepest processing.
    Flashcard,
    /// A situation-simulation scene (SV-10): deliberate practice, but with
    /// PRODUCTION and a real conversational partner. Sits below the flashcard
    /// on the depth ladder because a scene is not a graded retrieval — it is
    /// cued, forgiving, and half of it is comprehension — and above watching,
    /// because the learner has to answer.
    Chat,
    /// Subtitled video with the tab visible AND focused: audio, text, and
    /// picture together, with the user demonstrably present. Also covers a
    /// PAUSED video the user is actively working on (hovering a word for a
    /// gloss) — that is studying, not idling.
    Watch,
    /// The Savi condensed-episode player. Attended audio over known material.
    Relisten,
    /// Video playing while the tab is hidden or unfocused — the user is only
    /// *hearing* it. Deliberately distinct from [`ActivityKind::Watch`]: no
    /// subtitles are being read, so the processing depth is not comparable.
    Listen,
    /// Incidental exposure picked up by the OS audio tap.
    Ambient,
}

impl ActivityKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            ActivityKind::Flashcard => "flashcard",
            ActivityKind::Chat => "chat",
            ActivityKind::Watch => "watch",
            ActivityKind::Relisten => "relisten",
            ActivityKind::Listen => "listen",
            ActivityKind::Ambient => "ambient",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "flashcard" => ActivityKind::Flashcard,
            "chat" => ActivityKind::Chat,
            "watch" => ActivityKind::Watch,
            "relisten" => ActivityKind::Relisten,
            "listen" => ActivityKind::Listen,
            "ambient" => ActivityKind::Ambient,
            _ => return None,
        })
    }

    /// Every variant, in depth-ladder order. Keeps report scaffolding and the
    /// UI palette from drifting out of sync with the enum.
    pub const ALL: [ActivityKind; 6] = [
        ActivityKind::Flashcard,
        ActivityKind::Chat,
        ActivityKind::Watch,
        ActivityKind::Relisten,
        ActivityKind::Listen,
        ActivityKind::Ambient,
    ];
}

/// The gloss environment a session ran under — the free-choice axis the
/// [`ActivityKind`] depth ladder can't express (SV-30 follow-up: measured WPM).
/// Session-level by design: within one glossed watch session individual tokens
/// still split bare/glossed per the recall threshold, so this records the
/// *mode*, not any token's outcome. `None` where the axis is meaningless
/// (ambient, flashcard) and on all history.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum GlossMode {
    /// No automatic gloss labels — subtitles unaided (hover may still occur).
    Bare,
    /// Auto-gloss labels were enabled for the session.
    Glossed,
    /// Forward-compat: a mode this build doesn't know. Parses without failing
    /// the batch; [`EngagementSession::sanitize`] normalizes it to `None`, so
    /// it is never stored.
    #[serde(other)]
    Unknown,
}

impl GlossMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            GlossMode::Bare => "bare",
            GlossMode::Glossed => "glossed",
            GlossMode::Unknown => "unknown",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "bare" => GlossMode::Bare,
            "glossed" => GlossMode::Glossed,
            _ => return None,
        })
    }
}

/// A contiguous block of actively-engaged learning time.
///
/// `engaged_ms` is *accrued* time, not the wall span — a 5-minute block during
/// which the user alt-tabbed away twice carries less than 5 minutes. The
/// invariant `engaged_ms <= ended_at_ms - started_at_ms` is enforced by
/// [`EngagementSession::sanitize`] at both write points.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngagementSession {
    pub id: String,
    pub kind: ActivityKind,
    /// BCP-47-ish language code, e.g. "ja", "es".
    pub lang: String,
    /// Provenance — the *method*, where the kind is the *depth*:
    /// `"watch:<episodeId>"`, `"relisten:<episodeId>"`,
    /// `"flashcard:<sessionId>"`, `"ambient:<bundleId>"`.
    pub source: Option<String>,
    /// Accrued engaged milliseconds. Always > 0 on a stored row.
    pub engaged_ms: i64,
    /// Epoch ms (UTC) of the first accrual — the attribution anchor, playing
    /// the `occurred_at_ms` role the other two streams use.
    pub started_at_ms: i64,
    /// Epoch ms (UTC) of the last accrual.
    pub ended_at_ms: i64,
    /// The device's UTC offset in MINUTES east of UTC at capture time
    /// (`-new Date().getTimezoneOffset()`; −180 in Buenos Aires).
    ///
    /// Recorded because it cannot be backfilled onto append-only history: with
    /// it, a client can render "the local day where I was at the time" — so
    /// relocating never retroactively re-buckets past days and silently breaks
    /// a streak. `default` so a client that omits it degrades to UTC rather
    /// than failing the whole batch.
    #[serde(default)]
    pub tz_offset_min: i32,
    /// Overlap-merged milliseconds of actual speech the user was exposed to in
    /// this session (subtitle-cue merge for watch/listen/relisten, Whisper/VAD
    /// speech time for ambient). Paired with `spoken_token_count` — measured
    /// WPM = tokens / minutes of speech. `None` on history and on kinds whose
    /// emitter can't measure it; [`sanitize`](Self::sanitize) drops a lone
    /// half, so downstream code may rely on both-or-neither.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speaking_ms: Option<i64>,
    /// Whitespace tokens of the speech behind `speaking_ms` (the same raw-token
    /// convention the show-simulation WPM uses — function words count).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spoken_token_count: Option<i64>,
    /// The gloss environment the session ran under; see [`GlossMode`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gloss_mode: Option<GlossMode>,
    pub created_at_ms: i64,
}

impl EngagementSession {
    /// A session anchored to *now*; callers overwrite the timing fields with
    /// the clock's own stamps. Mirrors `TokenEncounter::new`.
    pub fn new(
        kind: ActivityKind,
        lang: &str,
        engaged_ms: i64,
        source: Option<String>,
    ) -> Self {
        let now = now_ms();
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            kind,
            lang: lang.into(),
            source,
            engaged_ms,
            started_at_ms: now - engaged_ms.max(0),
            ended_at_ms: now,
            tz_offset_min: 0,
            speaking_ms: None,
            spoken_token_count: None,
            gloss_mode: None,
            created_at_ms: now,
        }
    }

    /// Clamp a client-supplied session into the range the invariants allow.
    ///
    /// Returns `false` when the row carries no usable credit and should be
    /// dropped. **Drop, never reject**: the daemon outbox retries until it is
    /// acked, so refusing a malformed row would wedge the queue forever.
    ///
    /// Sessions are minutes of credit each, so a buggy or hostile client could
    /// distort every stat downstream. Shared by the daemon write route and the
    /// cloud ingest so both agree, with one test table.
    pub fn sanitize(&mut self, now_ms: i64) -> bool {
        // A device whose clock is wildly ahead would park credit in the future
        // where no window ever selects it. Pull it back to now, preserving the
        // span so the invariant below still holds.
        if self.started_at_ms > now_ms + MAX_FUTURE_SKEW_MS {
            let span = (self.ended_at_ms - self.started_at_ms).max(0);
            self.started_at_ms = now_ms;
            self.ended_at_ms = now_ms + span;
        }
        // Cap first: it bounds every repair below, so no malformed record can
        // mint more credit than a well-formed one.
        self.engaged_ms = self.engaged_ms.min(MAX_SESSION_MS);

        if self.ended_at_ms < self.started_at_ms {
            // The wall stamps are incoherent — the system clock stepped
            // backward mid-session. Credit accrues from a MONOTONIC clock, so
            // `engaged_ms` survives exactly this, which is why the clock reads
            // duration there and wall time only for the stamps. Keep the
            // duration and rebuild the span from it rather than discarding a
            // real stretch of learning.
            self.ended_at_ms = self.started_at_ms + self.engaged_ms.max(0);
        } else {
            // A coherent span: the two clocks agree on the shape of the
            // session and may differ by a little drift. Absorb the drift, but
            // don't let credit exceed the window it claims to cover.
            let span = self.ended_at_ms - self.started_at_ms;
            if self.engaged_ms > span + SPAN_GRACE_MS {
                self.engaged_ms = span;
            }
        }

        // An offset outside ±14:00 is not a real timezone.
        self.tz_offset_min = self.tz_offset_min.clamp(-14 * 60, 14 * 60);

        // Speech stats: a WPM datum needs both halves, and exposure cannot
        // exceed the credit actually accrued — clamping AFTER the engaged_ms
        // repairs above so the bound is the final one.
        self.speaking_ms = self
            .speaking_ms
            .filter(|&ms| ms > 0)
            .map(|ms| ms.min(self.engaged_ms));
        self.spoken_token_count = self.spoken_token_count.filter(|&n| n > 0);
        if self.speaking_ms.is_none() || self.spoken_token_count.is_none() {
            self.speaking_ms = None;
            self.spoken_token_count = None;
        }
        if self.gloss_mode == Some(GlossMode::Unknown) {
            self.gloss_mode = None;
        }

        self.engaged_ms > 0
    }
}

// ── Level 2: UTC bucketing ───────────────────────────────────────────────────

/// Engaged milliseconds for one `(bucket, kind)` pair. Sparse — a bucket with
/// no activity is simply absent, and the client zero-fills what it renders.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngagementBucket {
    /// Epoch ms (UTC) of the bucket's start — a multiple of the bucket width.
    pub bucket_start_ms: i64,
    pub kind: ActivityKind,
    pub engaged_ms: i64,
}

/// Totals per activity kind.
///
/// Explicit fields rather than a map on purpose: the TS mirror stays
/// exhaustive, and adding a sixth [`ActivityKind`] becomes a compile error here
/// instead of a silently-missing zero in every chart.
#[derive(
    Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "camelCase")]
pub struct EngagementByKind {
    pub flashcard_ms: i64,
    pub chat_ms: i64,
    pub watch_ms: i64,
    pub relisten_ms: i64,
    pub listen_ms: i64,
    pub ambient_ms: i64,
}

impl EngagementByKind {
    pub fn add(&mut self, kind: ActivityKind, ms: i64) {
        match kind {
            ActivityKind::Flashcard => self.flashcard_ms += ms,
            ActivityKind::Chat => self.chat_ms += ms,
            ActivityKind::Watch => self.watch_ms += ms,
            ActivityKind::Relisten => self.relisten_ms += ms,
            ActivityKind::Listen => self.listen_ms += ms,
            ActivityKind::Ambient => self.ambient_ms += ms,
        }
    }

    pub fn total_ms(&self) -> i64 {
        self.flashcard_ms
            + self.chat_ms
            + self.watch_ms
            + self.relisten_ms
            + self.listen_ms
            + self.ambient_ms
    }
}

/// One provenance's total — "which shows did the time go to".
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceTotal {
    pub source: String,
    pub kind: ActivityKind,
    pub engaged_ms: i64,
}

/// How many provenances a report will name before truncating.
pub const TOP_SOURCES: usize = 20;

/// Fold sessions into fixed UTC buckets.
///
/// A session's whole `engaged_ms` is attributed to the bucket containing its
/// `started_at_ms` — [`MAX_SESSION_MS`] bounds the error this introduces at a
/// bucket (and hence day) boundary. Output is sorted by
/// `(bucket_start_ms, kind)` so the wire order is deterministic and diffable.
pub fn bucket_over(
    sessions: &[EngagementSession],
    bucket_ms: i64,
) -> Vec<EngagementBucket> {
    assert!(bucket_ms > 0, "bucket width must be positive");
    let mut totals: std::collections::BTreeMap<(i64, ActivityKind), i64> =
        Default::default();
    for s in sessions {
        if s.engaged_ms <= 0 {
            continue;
        }
        // div_euclid, not `/`: pre-1970 instants must floor, not truncate
        // toward zero, or the last bucket of 1969 would collide with the first
        // of 1970.
        let start = s.started_at_ms.div_euclid(bucket_ms) * bucket_ms;
        *totals.entry((start, s.kind)).or_insert(0) += s.engaged_ms;
    }
    totals
        .into_iter()
        .map(|((bucket_start_ms, kind), engaged_ms)| EngagementBucket {
            bucket_start_ms,
            kind,
            engaged_ms,
        })
        .collect()
}

/// One kind's speech-exposure sums; measured WPM = tokens / (ms / 60000).
#[derive(
    Debug, Clone, Copy, Default, PartialEq, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "camelCase")]
pub struct SpeechTotal {
    pub speaking_ms: i64,
    pub spoken_token_count: i64,
}

/// Speech-exposure totals per activity kind — the measured-WPM report seam.
/// Explicit fields for the same reason as [`EngagementByKind`]: a sixth kind
/// becomes a compile error, not a silently-missing zero.
#[derive(
    Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "camelCase")]
pub struct SpeechByKind {
    pub flashcard: SpeechTotal,
    pub chat: SpeechTotal,
    pub watch: SpeechTotal,
    pub relisten: SpeechTotal,
    pub listen: SpeechTotal,
    pub ambient: SpeechTotal,
}

impl SpeechByKind {
    pub fn add(
        &mut self,
        kind: ActivityKind,
        speaking_ms: i64,
        spoken_token_count: i64,
    ) {
        let slot = match kind {
            ActivityKind::Flashcard => &mut self.flashcard,
            ActivityKind::Chat => &mut self.chat,
            ActivityKind::Watch => &mut self.watch,
            ActivityKind::Relisten => &mut self.relisten,
            ActivityKind::Listen => &mut self.listen,
            ActivityKind::Ambient => &mut self.ambient,
        };
        slot.speaking_ms += speaking_ms;
        slot.spoken_token_count += spoken_token_count;
    }
}

/// Sum speech exposure by kind. Rows without stats (all history, and kinds
/// whose emitter can't measure) contribute nothing — the caller must never
/// treat their absence as "zero WPM".
pub fn speech_over(sessions: &[EngagementSession]) -> SpeechByKind {
    let mut by = SpeechByKind::default();
    for s in sessions {
        if let (Some(ms), Some(tokens)) = (s.speaking_ms, s.spoken_token_count)
        {
            if ms > 0 && tokens > 0 {
                by.add(s.kind, ms, tokens);
            }
        }
    }
    by
}

/// Sum sessions by kind, ignoring time entirely.
pub fn totals_over(sessions: &[EngagementSession]) -> EngagementByKind {
    let mut by = EngagementByKind::default();
    for s in sessions {
        if s.engaged_ms > 0 {
            by.add(s.kind, s.engaged_ms);
        }
    }
    by
}

/// The heaviest provenances, engaged-ms descending, capped at [`TOP_SOURCES`].
/// Sessions with no `source` are skipped. Ties break on the source string so
/// the order is stable across runs.
pub fn top_sources_over(sessions: &[EngagementSession]) -> Vec<SourceTotal> {
    let mut totals: std::collections::BTreeMap<(String, ActivityKind), i64> =
        Default::default();
    for s in sessions {
        let Some(source) = s.source.as_deref() else {
            continue;
        };
        if s.engaged_ms <= 0 {
            continue;
        }
        *totals.entry((source.to_string(), s.kind)).or_insert(0) +=
            s.engaged_ms;
    }
    let mut out: Vec<SourceTotal> = totals
        .into_iter()
        .map(|((source, kind), engaged_ms)| SourceTotal {
            source,
            kind,
            engaged_ms,
        })
        .collect();
    out.sort_by(|a, b| {
        b.engaged_ms
            .cmp(&a.engaged_ms)
            .then_with(|| a.source.cmp(&b.source))
    });
    out.truncate(TOP_SOURCES);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(
        kind: ActivityKind,
        started_at_ms: i64,
        engaged_ms: i64,
    ) -> EngagementSession {
        EngagementSession {
            id: uuid::Uuid::new_v4().to_string(),
            kind,
            lang: "es".into(),
            source: None,
            engaged_ms,
            started_at_ms,
            ended_at_ms: started_at_ms + engaged_ms,
            tz_offset_min: 0,
            speaking_ms: None,
            spoken_token_count: None,
            gloss_mode: None,
            created_at_ms: started_at_ms,
        }
    }

    #[test]
    fn activity_kind_strings_round_trip() {
        for kind in ActivityKind::ALL {
            assert_eq!(ActivityKind::parse(kind.as_str()), Some(kind));
        }
        assert_eq!(ActivityKind::parse("watching"), None);
        assert_eq!(ActivityKind::parse("bare"), None);
    }

    #[test]
    fn wire_spelling_is_camel_key_snake_value() {
        let mut s = session(ActivityKind::Listen, 1_700_000_000_000, 90_000);
        s.tz_offset_min = -180;
        s.source = Some("watch:netflix:80209013".into());
        let json = serde_json::to_string(&s).unwrap();

        assert!(json.contains(r#""kind":"listen""#), "json: {json}");
        assert!(json.contains(r#""engagedMs":90000"#), "json: {json}");
        assert!(json.contains(r#""startedAtMs":"#), "json: {json}");
        assert!(json.contains(r#""tzOffsetMin":-180"#), "json: {json}");

        let back: EngagementSession = serde_json::from_str(&json).unwrap();
        assert_eq!(back, s);
    }

    #[test]
    fn tz_offset_defaults_to_utc_when_a_client_omits_it() {
        // Forward-compat with any client that predates the field: degrade to
        // UTC rather than rejecting the whole batch.
        let json = concat!(
            r#"{"#,
            "\n",
            r#"            "id": "s1", "kind": "watch", "lang": "es", "#,
            r#""source": null,"#,
            "\n",
            r#"            "engagedMs": 1000, "startedAtMs": 10, "#,
            r#""endedAtMs": 1010, "createdAtMs": 1010"#,
            "\n",
            r#"        }"#,
        );
        let parsed: EngagementSession = serde_json::from_str(json).unwrap();
        assert_eq!(parsed.tz_offset_min, 0);
        assert_eq!(parsed.kind, ActivityKind::Watch);
    }

    #[test]
    fn sanitize_drops_non_positive_credit() {
        let now = 1_700_000_000_000;
        let mut zero = session(ActivityKind::Watch, now, 0);
        assert!(!zero.sanitize(now), "a zero-credit row carries nothing");

        let mut negative = session(ActivityKind::Watch, now, -5_000);
        assert!(!negative.sanitize(now));
    }

    #[test]
    fn sanitize_clamps_credit_to_the_wall_span() {
        let now = 1_700_000_000_000;
        let mut s = session(ActivityKind::Watch, now, 1_000);
        // Claim 4 minutes of credit inside a 1-second window.
        s.engaged_ms = 240_000;
        s.ended_at_ms = s.started_at_ms + 1_000;
        assert!(s.sanitize(now));
        assert_eq!(s.engaged_ms, 1_000);
    }

    #[test]
    fn sanitize_tolerates_small_jitter_against_the_span() {
        let now = 1_700_000_000_000;
        let mut s = session(ActivityKind::Relisten, now, 61_000);
        // 1s over — monotonic-vs-wall drift
        s.ended_at_ms = s.started_at_ms + 60_000;
        assert!(s.sanitize(now));
        assert_eq!(
            s.engaged_ms, 61_000,
            "benign jitter must not be clamped away"
        );
    }

    #[test]
    fn sanitize_caps_at_max_session() {
        let now = 1_700_000_000_000;
        let mut s = session(ActivityKind::Listen, now, 60 * 60_000);
        assert!(s.sanitize(now));
        assert_eq!(s.engaged_ms, MAX_SESSION_MS);
    }

    #[test]
    fn sanitize_pulls_back_a_wildly_future_clock() {
        let now = 1_700_000_000_000;
        // A device whose clock is a year ahead would park credit where no
        // window ever selects it.
        let mut s =
            session(ActivityKind::Watch, now + 365 * 24 * 60 * 60_000, 60_000);
        assert!(s.sanitize(now));
        assert_eq!(s.started_at_ms, now);
        assert_eq!(s.ended_at_ms, now + 60_000);
        assert_eq!(s.engaged_ms, 60_000);
    }

    #[test]
    fn sanitize_keeps_monotonic_credit_when_the_wall_clock_stepped_backward() {
        let now = 1_700_000_000_000;
        let mut s = session(ActivityKind::Watch, now, 1_000);
        // An NTP correction (or the user editing the clock) lands `ended`
        // before `started`. The credit came from a monotonic clock and is
        // still good — that is the whole reason accrual doesn't use Date.now().
        s.ended_at_ms = s.started_at_ms - 10_000;

        assert!(
            s.sanitize(now),
            "real engaged time must survive a clock step"
        );
        assert_eq!(s.engaged_ms, 1_000, "monotonic duration is authoritative");
        assert_eq!(
            s.ended_at_ms,
            s.started_at_ms + 1_000,
            "the incoherent span is rebuilt from the credit"
        );
    }

    #[test]
    fn an_inverted_span_still_cannot_mint_more_than_the_cap() {
        let now = 1_700_000_000_000;
        let mut s = session(ActivityKind::Watch, now, 60 * 60_000);
        s.ended_at_ms = s.started_at_ms - 1;

        assert!(s.sanitize(now));
        assert_eq!(
            s.engaged_ms, MAX_SESSION_MS,
            "the cap bounds the repair path too"
        );
        assert_eq!(s.ended_at_ms, s.started_at_ms + MAX_SESSION_MS);
    }

    #[test]
    fn sanitize_drops_an_inverted_span_carrying_no_credit() {
        let now = 1_700_000_000_000;
        let mut s = session(ActivityKind::Watch, now, 0);
        s.ended_at_ms = s.started_at_ms - 10_000;
        assert!(!s.sanitize(now), "nothing to salvage without credit");
        assert_eq!(s.ended_at_ms, s.started_at_ms);
    }

    #[test]
    fn sanitize_clamps_an_impossible_offset() {
        let now = 1_700_000_000_000;
        let mut s = session(ActivityKind::Watch, now, 1_000);
        s.tz_offset_min = 99_999;
        assert!(s.sanitize(now));
        assert_eq!(s.tz_offset_min, 14 * 60);
    }

    #[test]
    fn buckets_align_to_the_bucket_grid() {
        let grid = 1_700_000_000_000i64.div_euclid(DEFAULT_BUCKET_MS)
            * DEFAULT_BUCKET_MS;
        // Three sessions inside one 15-minute bucket, one in the next.
        let sessions = vec![
            session(ActivityKind::Watch, grid + 10, 60_000),
            session(ActivityKind::Watch, grid + 500_000, 30_000),
            session(ActivityKind::Listen, grid + 600_000, 20_000),
            session(ActivityKind::Watch, grid + DEFAULT_BUCKET_MS + 1, 15_000),
        ];
        let buckets = bucket_over(&sessions, DEFAULT_BUCKET_MS);

        assert_eq!(
            buckets,
            vec![
                EngagementBucket {
                    bucket_start_ms: grid,
                    kind: ActivityKind::Watch,
                    engaged_ms: 90_000
                },
                EngagementBucket {
                    bucket_start_ms: grid,
                    kind: ActivityKind::Listen,
                    engaged_ms: 20_000
                },
                EngagementBucket {
                    bucket_start_ms: grid + DEFAULT_BUCKET_MS,
                    kind: ActivityKind::Watch,
                    engaged_ms: 15_000,
                },
            ]
        );
        assert!(buckets
            .iter()
            .all(|b| b.bucket_start_ms % DEFAULT_BUCKET_MS == 0));
    }

    #[test]
    fn every_real_world_utc_offset_lands_on_a_bucket_boundary() {
        // The whole reason the bucket width is 15 minutes: the client must be
        // able to cut a local midnight exactly, for any zone that exists.
        for offset_min in [-720, -480, -210, -180, 0, 330, 345, 540, 765, 840] {
            let offset_ms = offset_min as i64 * 60_000;
            assert_eq!(
                offset_ms.rem_euclid(DEFAULT_BUCKET_MS),
                0,
                "offset {offset_min} min does not align to the bucket grid"
            );
        }
    }

    #[test]
    fn buckets_skip_zero_credit_and_stay_sparse() {
        let grid = 0;
        let sessions = vec![
            session(ActivityKind::Watch, grid, 0),
            session(ActivityKind::Watch, grid + 10 * DEFAULT_BUCKET_MS, 1_000),
        ];
        let buckets = bucket_over(&sessions, DEFAULT_BUCKET_MS);
        assert_eq!(
            buckets.len(),
            1,
            "empty buckets are absent, not zero-filled"
        );
        assert_eq!(buckets[0].bucket_start_ms, 10 * DEFAULT_BUCKET_MS);
    }

    #[test]
    fn buckets_floor_pre_epoch_instants() {
        // div_euclid, not `/`: truncation toward zero would fold the last
        // bucket of 1969 into the first of 1970.
        let buckets = bucket_over(
            &[session(ActivityKind::Watch, -1, 1_000)],
            DEFAULT_BUCKET_MS,
        );
        assert_eq!(buckets[0].bucket_start_ms, -DEFAULT_BUCKET_MS);
    }

    #[test]
    fn totals_partition_by_kind() {
        let sessions = vec![
            session(ActivityKind::Watch, 0, 60_000),
            session(ActivityKind::Watch, 1_000, 30_000),
            session(ActivityKind::Flashcard, 2_000, 45_000),
            session(ActivityKind::Ambient, 3_000, 5_000),
        ];
        let totals = totals_over(&sessions);
        assert_eq!(totals.watch_ms, 90_000);
        assert_eq!(totals.flashcard_ms, 45_000);
        assert_eq!(totals.ambient_ms, 5_000);
        assert_eq!(totals.listen_ms, 0);
        assert_eq!(totals.total_ms(), 140_000);
    }

    #[test]
    fn top_sources_rank_by_time_and_cap() {
        let mut sessions = Vec::new();
        for i in 0..(TOP_SOURCES + 5) {
            let mut s = session(
                ActivityKind::Watch,
                i as i64 * 1_000,
                (i as i64 + 1) * 1_000,
            );
            s.source = Some(format!("watch:ep{i:02}"));
            sessions.push(s);
        }
        // One sourceless session must not become a phantom entry.
        sessions.push(session(ActivityKind::Ambient, 0, 99_000));

        let top = top_sources_over(&sessions);
        assert_eq!(top.len(), TOP_SOURCES);
        assert_eq!(top[0].source, format!("watch:ep{:02}", TOP_SOURCES + 4));
        assert!(top.windows(2).all(|w| w[0].engaged_ms >= w[1].engaged_ms));
    }

    #[test]
    fn top_sources_sum_the_same_source_across_sessions() {
        let mut a = session(ActivityKind::Relisten, 0, 60_000);
        a.source = Some("relisten:Show/S01E01".into());
        let mut b = session(ActivityKind::Relisten, 60_000, 30_000);
        b.source = Some("relisten:Show/S01E01".into());

        let top = top_sources_over(&[a, b]);
        assert_eq!(top.len(), 1);
        assert_eq!(top[0].engaged_ms, 90_000);
    }

    #[test]
    fn a_source_watched_and_then_listened_to_splits_by_depth() {
        // The same episode at two depths must not be merged — the split is the
        // entire point of having `listen` distinct from `watch`.
        let mut watched = session(ActivityKind::Watch, 0, 60_000);
        watched.source = Some("watch:netflix:80209013".into());
        let mut heard = session(ActivityKind::Listen, 60_000, 40_000);
        heard.source = Some("watch:netflix:80209013".into());

        let top = top_sources_over(&[watched, heard]);
        assert_eq!(top.len(), 2);
        assert_eq!(top[0].kind, ActivityKind::Watch);
        assert_eq!(top[1].kind, ActivityKind::Listen);
    }

    #[test]
    fn empty_input_reports_nothing() {
        assert!(bucket_over(&[], DEFAULT_BUCKET_MS).is_empty());
        assert_eq!(totals_over(&[]), EngagementByKind::default());
        assert!(top_sources_over(&[]).is_empty());
    }

    // ── Speech stats (measured WPM) ──────────────────────────────────────────

    #[test]
    fn speech_fields_default_to_none_when_a_client_omits_them() {
        // Every pre-speech-stats client and all history: the fields are simply
        // absent, and the row must parse — never fail the batch.
        let json = concat!(
            r#"{"#,
            "\n",
            r#"            "id": "s1", "kind": "watch", "lang": "es", "#,
            r#""source": null,"#,
            "\n",
            r#"            "engagedMs": 1000, "startedAtMs": 10, "#,
            r#""endedAtMs": 1010, "createdAtMs": 1010"#,
            "\n",
            r#"        }"#,
        );
        let parsed: EngagementSession = serde_json::from_str(json).unwrap();
        assert_eq!(parsed.speaking_ms, None);
        assert_eq!(parsed.spoken_token_count, None);
        assert_eq!(parsed.gloss_mode, None);
    }

    #[test]
    fn speech_wire_spelling_round_trips() {
        let mut s = session(ActivityKind::Watch, 1_700_000_000_000, 90_000);
        s.speaking_ms = Some(60_000);
        s.spoken_token_count = Some(140);
        s.gloss_mode = Some(GlossMode::Glossed);
        let json = serde_json::to_string(&s).unwrap();

        assert!(json.contains(r#""speakingMs":60000"#), "json: {json}");
        assert!(json.contains(r#""spokenTokenCount":140"#), "json: {json}");
        assert!(json.contains(r#""glossMode":"glossed""#), "json: {json}");

        let back: EngagementSession = serde_json::from_str(&json).unwrap();
        assert_eq!(back, s);
    }

    #[test]
    fn an_unrecognized_gloss_mode_survives_parsing_and_sanitizes_to_none() {
        // A future client shipping a third mode must not wedge today's batch
        // ingest; the row keeps its credit and only the mode degrades.
        let json = concat!(
            r#"{"#,
            "\n",
            r#"            "id": "s1", "kind": "watch", "lang": "es", "#,
            r#""source": null,"#,
            "\n",
            r#"            "engagedMs": 1000, "startedAtMs": 10, "#,
            r#""endedAtMs": 1010, "createdAtMs": 1010,"#,
            "\n",
            r#"            "glossMode": "subliminal""#,
            "\n",
            r#"        }"#,
        );
        let mut parsed: EngagementSession = serde_json::from_str(json).unwrap();
        assert_eq!(parsed.gloss_mode, Some(GlossMode::Unknown));
        assert!(parsed.sanitize(2_000));
        assert_eq!(parsed.gloss_mode, None, "unknown modes are never stored");
    }

    #[test]
    fn sanitize_clamps_speech_exposure_to_engaged_credit() {
        // You cannot have heard more speech than the time you were engaged.
        let now = 1_700_000_000_000;
        let mut s = session(ActivityKind::Watch, now, 60_000);
        s.speaking_ms = Some(90_000);
        s.spoken_token_count = Some(200);
        assert!(s.sanitize(now + 60_000));
        assert_eq!(s.speaking_ms, Some(60_000));
        assert_eq!(s.spoken_token_count, Some(200));
    }

    #[test]
    fn sanitize_drops_a_lone_or_non_positive_speech_half() {
        // A WPM datum needs both halves; half a datum is noise downstream.
        let now = 1_700_000_000_000;

        let mut tokens_only = session(ActivityKind::Watch, now, 60_000);
        tokens_only.spoken_token_count = Some(200);
        assert!(tokens_only.sanitize(now + 60_000));
        assert_eq!(tokens_only.spoken_token_count, None);

        let mut ms_only = session(ActivityKind::Watch, now, 60_000);
        ms_only.speaking_ms = Some(30_000);
        assert!(ms_only.sanitize(now + 60_000));
        assert_eq!(ms_only.speaking_ms, None);

        let mut zeroed = session(ActivityKind::Ambient, now, 60_000);
        zeroed.speaking_ms = Some(0);
        zeroed.spoken_token_count = Some(-5);
        assert!(zeroed.sanitize(now + 60_000));
        assert_eq!(
            (zeroed.speaking_ms, zeroed.spoken_token_count),
            (None, None)
        );
    }

    #[test]
    fn gloss_mode_strings_round_trip() {
        for mode in [GlossMode::Bare, GlossMode::Glossed] {
            assert_eq!(GlossMode::parse(mode.as_str()), Some(mode));
        }
        assert_eq!(GlossMode::parse("subliminal"), None);
    }

    #[test]
    fn speech_totals_sum_by_kind_and_skip_rows_without_stats() {
        let mut watched = session(ActivityKind::Watch, 0, 120_000);
        watched.speaking_ms = Some(80_000);
        watched.spoken_token_count = Some(200);
        let mut watched2 = session(ActivityKind::Watch, 200_000, 60_000);
        watched2.speaking_ms = Some(40_000);
        watched2.spoken_token_count = Some(100);
        let mut ambient = session(ActivityKind::Ambient, 400_000, 60_000);
        ambient.speaking_ms = Some(10_000);
        ambient.spoken_token_count = Some(30);
        // History without stats contributes engaged time but no speech datum.
        let legacy = session(ActivityKind::Watch, 600_000, 60_000);

        let speech = speech_over(&[watched, watched2, ambient, legacy]);
        assert_eq!(speech.watch.speaking_ms, 120_000);
        assert_eq!(speech.watch.spoken_token_count, 300);
        assert_eq!(speech.ambient.speaking_ms, 10_000);
        assert_eq!(speech.relisten, SpeechTotal::default());
        assert_eq!(speech.flashcard, SpeechTotal::default());
    }
}
