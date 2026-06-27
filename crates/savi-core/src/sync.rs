//! Sync wire types — the push/pull payloads exchanged between the daemon and
//! the cloud. This IS the whole sync protocol (CLAUDE.md): `POST /events` with
//! a batch (idempotent on the client-generated UUID), `GET /events?since=<seq>`
//! to pull events authored elsewhere, ordered by a server-assigned monotonic
//! `seq`. Derived state is never synced — it is recomputed from these events,
//! so convergence is a property of the event *set*, independent of order.

use crate::encounter::{LearningAction, TokenEncounter};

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
}

impl EventBatch {
    pub fn len(&self) -> usize {
        self.encounters.len() + self.actions.len()
    }

    pub fn is_empty(&self) -> bool {
        self.encounters.is_empty() && self.actions.is_empty()
    }
}

/// Cloud response to a push: how many rows were newly stored (dedup-aware) and
/// the highest server `seq` now assigned.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushResponse {
    pub stored: usize,
    pub max_seq: i64,
}

/// An event tagged with the server `seq` it was assigned at ingest. The pull
/// stream interleaves encounters and actions; the client dedupes by UUID and
/// advances its cursor to the max `seq` seen.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seq<T> {
    pub seq: i64,
    #[serde(flatten)]
    pub event: T,
}

/// Cloud response to a pull. `cursor` is the max `seq` in this page (the
/// client's next `since`); it equals the requested cursor when nothing is new.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PulledEvents {
    pub encounters: Vec<Seq<TokenEncounter>>,
    pub actions: Vec<Seq<LearningAction>>,
    pub cursor: i64,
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
    fn seq_wrapper_flattens_the_event_inline() {
        let s = Seq { seq: 7, event: TokenEncounter::new("ja", "黙秘", None) };
        let json = serde_json::to_value(&s).unwrap();
        // `seq` and the encounter's fields live at the same level (flattened).
        assert_eq!(json["seq"], 7);
        assert_eq!(json["surface"], "黙秘");
        let round: Seq<TokenEncounter> = serde_json::from_value(json).unwrap();
        assert_eq!(round, s);
    }

    #[test]
    fn batch_round_trips_through_json() {
        let b = EventBatch {
            encounters: vec![TokenEncounter::new("ja", "黙秘", Some("ambient:Spotify".into()))],
            actions: vec![LearningAction::marked_known("ja", "容疑者")],
        };
        let json = serde_json::to_string(&b).unwrap();
        let back: EventBatch = serde_json::from_str(&json).unwrap();
        assert_eq!(back, b);
    }
}
