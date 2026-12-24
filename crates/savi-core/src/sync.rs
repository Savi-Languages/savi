//! Sync wire types — the push payload exchanged between a client and the cloud.
//! Sync is **push-only** (CLAUDE.md): `POST /events` with a batch, idempotent
//! on the client-generated UUID. There is no pull and no cursor — clients read
//! derived state (Level-2) from the cloud, which is the sole source of truth.

use crate::encounter::{LearningAction, TokenEncounter};
use crate::engagement::EngagementSession;
use crate::review::ReviewEvent;

/// A batch of source events pushed to the cloud. Heterogeneous on purpose: a
/// single round-trip carries new exposures, deliberate actions, engaged time,
/// and review ratings. Idempotent — re-pushing the same client UUIDs is a
/// no-op server-side.
///
/// Every field is `#[serde(default)]` and there is no `deny_unknown_fields`, so
/// the four streams evolve independently: a new client talking to an old cloud
/// has its extra array dropped silently rather than 400-ing the whole batch,
/// and an old client talking to a new cloud yields an empty one.
#[derive(
    Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "camelCase")]
pub struct EventBatch {
    #[serde(default)]
    pub encounters: Vec<TokenEncounter>,
    #[serde(default)]
    pub actions: Vec<LearningAction>,
    /// Engaged-time blocks (SV-21). See [`crate::engagement`].
    #[serde(default)]
    pub sessions: Vec<EngagementSession>,
    /// Reviewer ratings (SV-20). See [`crate::review`].
    #[serde(default)]
    pub reviews: Vec<ReviewEvent>,
}

impl EventBatch {
    /// Total rows across every stream.
    ///
    /// Load-bearing: the desktop drain loop treats a zero count as "the outbox
    /// is empty" and stops draining, so a stream missing from this sum would
    /// never sync.
    pub fn len(&self) -> usize {
        self.encounters.len()
            + self.actions.len()
            + self.sessions.len()
            + self.reviews.len()
    }

    pub fn is_empty(&self) -> bool {
        self.encounters.is_empty()
            && self.actions.is_empty()
            && self.sessions.is_empty()
            && self.reviews.is_empty()
    }
}

/// Cloud response to a push: how many rows were newly stored (dedup-aware) and
/// the highest server `seq` now assigned (the cloud orders ingest by `seq`).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushResponse {
    pub stored: usize,
    pub max_seq: i64,
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::engagement::{ActivityKind, EngagementSession};
    use crate::review::{Direction, ReviewEvent};

    #[test]
    fn batch_len_and_empty() {
        let mut b = EventBatch::default();
        assert!(b.is_empty());
        b.encounters.push(TokenEncounter::new("ja", "黙秘", None));
        b.actions
            .push(LearningAction::flagged("ja", "容疑者", None));
        assert_eq!(b.len(), 2);
        assert!(!b.is_empty());
    }

    #[test]
    fn a_sessions_only_batch_is_not_empty() {
        // Regression guard: the desktop drain loop stops when a cycle moves
        // zero rows. If `len`/`is_empty` ignored sessions, an outbox holding
        // nothing but engaged time would look drained and never sync.
        let b = EventBatch {
            sessions: vec![EngagementSession::new(
                ActivityKind::Watch,
                "es",
                60_000,
                None,
            )],
            ..Default::default()
        };
        assert!(!b.is_empty());
        assert_eq!(b.len(), 1);
    }

    #[test]
    fn batch_round_trips_through_json() {
        let b = EventBatch {
            encounters: vec![TokenEncounter::new(
                "ja",
                "黙秘",
                Some("ambient:Spotify".into()),
            )],
            actions: vec![LearningAction::marked_known("ja", "容疑者")],
            sessions: vec![EngagementSession::new(
                ActivityKind::Relisten,
                "ja",
                90_000,
                Some("relisten:Show/S01E01".into()),
            )],
            reviews: vec![ReviewEvent::new(
                "es",
                "llevar",
                "to carry",
                Direction::Comprehension,
                3,
            )],
        };
        let json = serde_json::to_string(&b).unwrap();
        let back: EventBatch = serde_json::from_str(&json).unwrap();
        assert_eq!(back, b);
        assert_eq!(back.len(), 4);
    }

    #[test]
    fn a_batch_from_an_older_client_omits_the_newer_streams_entirely() {
        // Wire compat both ways: a missing key must mean "none", not a parse
        // failure that would wedge that client's whole outbox. Both SV-20 and
        // SV-21 added a stream, so a pre-both client sends neither.
        let json = r#"{"encounters":[],"actions":[]}"#;
        let parsed: EventBatch = serde_json::from_str(json).unwrap();
        assert!(parsed.sessions.is_empty());
        assert!(parsed.reviews.is_empty());
        assert!(parsed.is_empty());
    }
}
