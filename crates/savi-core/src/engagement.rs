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

mod reports;

pub use reports::{
    bucket_over, speech_over, top_sources_over, totals_over, EngagementBucket,
    EngagementByKind, SourceTotal, SpeechByKind, SpeechTotal, TOP_SOURCES,
};

use crate::event::now_ms;

use serde::{Deserialize, Serialize};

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
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize,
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
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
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
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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

#[cfg(test)]
mod tests;
