use serde::{Deserialize, Serialize};

use super::{ActivityKind, EngagementSession};

/// Engaged milliseconds for one `(bucket, kind)` pair. Sparse — a bucket with
/// no activity is simply absent, and the client zero-fills what it renders.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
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
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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
/// `started_at_ms`. [`MAX_SESSION_MS`](super::MAX_SESSION_MS) bounds the error
/// this introduces at a bucket (and hence day) boundary. Output is sorted by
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
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechTotal {
    pub speaking_ms: i64,
    pub spoken_token_count: i64,
}

/// Speech-exposure totals per activity kind — the measured-WPM report seam.
/// Explicit fields for the same reason as [`EngagementByKind`]: a sixth kind
/// becomes a compile error, not a silently-missing zero.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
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
