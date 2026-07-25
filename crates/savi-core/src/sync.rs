//! Sync wire types — the push payload exchanged between a client and the cloud.
//! Sync is **push-only** (CLAUDE.md): `POST /events` with a batch, idempotent on
//! the client-generated UUID. There is no pull and no cursor — clients read
//! derived state (Level-2) from the cloud, which is the sole source of truth.

use crate::encounter::{LearningAction, TokenEncounter};
use crate::review::ReviewEvent;

/// A batch of source events pushed to the cloud. Heterogeneous on purpose: a
/// single round-trip carries both new exposures and deliberate actions.
/// Idempotent — re-pushing the same client UUIDs is a no-op server-side.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventBatch {
    #[serde(default)]
    pub encounters: Vec<TokenEncounter>,
    #[serde(default)]
    pub actions: Vec<LearningAction>,
    /// SV-20 reviewer ratings — the third stream. `default` so pre-SV-20
    /// clients' batches (no `reviews` key) still deserialize.
    #[serde(default)]
    pub reviews: Vec<ReviewEvent>,
}

impl EventBatch {
    pub fn len(&self) -> usize {
        self.encounters.len() + self.actions.len() + self.reviews.len()
    }

    pub fn is_empty(&self) -> bool {
        self.encounters.is_empty() && self.actions.is_empty() && self.reviews.is_empty()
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

    #[test]
    fn batch_len_and_empty() {
        let mut b = EventBatch::default();
        assert!(b.is_empty());
        b.encounters.push(TokenEncounter::new("ja", "黙秘", None));
        b.actions.push(LearningAction::flagged("ja", "容疑者", None));
        assert_eq!(b.len(), 2);
        assert!(!b.is_empty());
    }

    #[test]
    fn batch_round_trips_through_json() {
        let b = EventBatch {
            encounters: vec![TokenEncounter::new("ja", "黙秘", Some("ambient:Spotify".into()))],
            actions: vec![LearningAction::marked_known("ja", "容疑者")],
            reviews: vec![ReviewEvent::new(
                "es",
                "llevar",
                "to carry",
                crate::review::Direction::Comprehension,
                3,
            )],
        };
        let json = serde_json::to_string(&b).unwrap();
        let back: EventBatch = serde_json::from_str(&json).unwrap();
        assert_eq!(back, b);
        assert_eq!(b.len(), 3);
    }

    #[test]
    fn pre_sv20_batch_without_reviews_key_deserializes() {
        let json = r#"{"encounters": [], "actions": []}"#;
        let b: EventBatch = serde_json::from_str(json).unwrap();
        assert!(b.reviews.is_empty());
        assert!(b.is_empty());
    }
}
