//! Daemon → cloud sync client.
//!
//! Local-first: capture always writes SQLite first; this drains the outbox to
//! the cloud out of band and pulls back events authored on the user's other
//! devices. The whole protocol is `POST /v1/events` (idempotent on UUID) +
//! `GET /v1/events?since=<seq>`. Convergence needs no merge logic — Level-2
//! state is recomputed from the event set (see savi-core).
//!
//! The orchestration ([`run_sync`]) is written over a [`Transport`] seam so it
//! is tested in-memory; [`HttpTransport`] is the thin ureq glue used in
//! production. The wire types are savi-core's, shared with the cloud, so the
//! formats cannot drift.

use savi_core::store::EventStore;
use savi_core::sync::{EventBatch, PulledEvents, PushResponse};

/// Max source rows of each kind pushed per round-trip.
const PUSH_BATCH: u32 = 500;

/// Re-pull a small window below the cursor each cycle. A higher `seq` can
/// commit before a lower one (the commit-visibility gap), so a strict cursor
/// could skip an event; the overlap re-fetches it and UUID dedup on insert
/// makes the redundant rows free.
const PULL_OVERLAP: i64 = 128;

#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error("store: {0}")]
    Store(#[from] savi_core::rusqlite::Error),
    #[error("transport: {0}")]
    Transport(String),
}

/// How a sync round talks to the cloud. One method per protocol verb.
pub trait Transport {
    fn push(&self, batch: &EventBatch) -> Result<PushResponse, SyncError>;
    fn pull(&self, since: i64) -> Result<PulledEvents, SyncError>;
}

#[derive(Debug, Default, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummary {
    pub pushed: usize,
    pub pulled: usize,
}

/// One full sync cycle for a store: drain the outbox upward (in batches), then
/// pull everything new downward (idempotent merge) and advance the cursor.
pub fn run_sync(store: &EventStore, transport: &dyn Transport) -> Result<SyncSummary, SyncError> {
    let mut pushed = 0;
    loop {
        let encounters = store.pending_encounters(PUSH_BATCH)?;
        let actions = store.pending_actions(PUSH_BATCH)?;
        if encounters.is_empty() && actions.is_empty() {
            break;
        }
        let enc_ids: Vec<String> = encounters.iter().map(|e| e.id.clone()).collect();
        let act_ids: Vec<String> = actions.iter().map(|a| a.id.clone()).collect();
        let n = encounters.len() + actions.len();
        transport.push(&EventBatch { encounters, actions })?;
        // Only mark synced after the cloud acked the push.
        store.mark_encounters_synced(&enc_ids)?;
        store.mark_actions_synced(&act_ids)?;
        pushed += n;
    }

    let since = (store.last_pulled_seq()? - PULL_OVERLAP).max(0);
    let pulled = transport.pull(since)?;
    let mut count = 0;
    for s in &pulled.encounters {
        store.insert_encounter(&s.event)?;
        count += 1;
    }
    for s in &pulled.actions {
        store.insert_action(&s.event)?;
        count += 1;
    }
    store.set_last_pulled_seq(pulled.cursor)?;
    Ok(SyncSummary { pushed, pulled: count })
}

/// Production transport: ureq calls to the cloud, bearer-authed with the
/// user's Supabase access token.
pub struct HttpTransport {
    base_url: String,
    token: String,
    agent: ureq::Agent,
}

impl HttpTransport {
    pub fn new(base_url: impl Into<String>, token: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_string(),
            token: token.into(),
            agent: ureq::agent(),
        }
    }

    fn bearer(&self) -> String {
        format!("Bearer {}", self.token)
    }
}

impl Transport for HttpTransport {
    fn push(&self, batch: &EventBatch) -> Result<PushResponse, SyncError> {
        self.agent
            .post(&format!("{}/v1/events", self.base_url))
            .set("authorization", &self.bearer())
            .send_json(batch)
            .map_err(|e| SyncError::Transport(e.to_string()))?
            .into_json()
            .map_err(|e| SyncError::Transport(e.to_string()))
    }

    fn pull(&self, since: i64) -> Result<PulledEvents, SyncError> {
        self.agent
            .get(&format!("{}/v1/events", self.base_url))
            .query("since", &since.to_string())
            .set("authorization", &self.bearer())
            .call()
            .map_err(|e| SyncError::Transport(e.to_string()))?
            .into_json()
            .map_err(|e| SyncError::Transport(e.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use savi_core::encounter::{LearningAction, TokenEncounter};
    use savi_core::sync::Seq;
    use std::cell::RefCell;
    use std::collections::HashSet;

    /// In-memory cloud with the real semantics: monotonic seq, UUID dedup.
    #[derive(Default)]
    struct FakeCloud {
        seq: i64,
        encounters: Vec<(i64, TokenEncounter)>,
        actions: Vec<(i64, LearningAction)>,
        seen: HashSet<String>,
    }

    struct FakeTransport(RefCell<FakeCloud>);

    impl Transport for FakeTransport {
        fn push(&self, batch: &EventBatch) -> Result<PushResponse, SyncError> {
            let mut c = self.0.borrow_mut();
            let mut stored = 0;
            for e in &batch.encounters {
                if c.seen.insert(e.id.clone()) {
                    c.seq += 1;
                    let s = c.seq;
                    c.encounters.push((s, e.clone()));
                    stored += 1;
                }
            }
            for a in &batch.actions {
                if c.seen.insert(a.id.clone()) {
                    c.seq += 1;
                    let s = c.seq;
                    c.actions.push((s, a.clone()));
                    stored += 1;
                }
            }
            Ok(PushResponse { stored, max_seq: c.seq })
        }

        fn pull(&self, since: i64) -> Result<PulledEvents, SyncError> {
            let c = self.0.borrow();
            let encounters: Vec<Seq<TokenEncounter>> = c
                .encounters
                .iter()
                .filter(|(s, _)| *s > since)
                .map(|(s, e)| Seq { seq: *s, event: e.clone() })
                .collect();
            let actions: Vec<Seq<LearningAction>> = c
                .actions
                .iter()
                .filter(|(s, _)| *s > since)
                .map(|(s, a)| Seq { seq: *s, event: a.clone() })
                .collect();
            let cursor = encounters
                .iter()
                .map(|s| s.seq)
                .chain(actions.iter().map(|s| s.seq))
                .max()
                .unwrap_or(since);
            Ok(PulledEvents { encounters, actions, cursor })
        }
    }

    #[test]
    fn run_sync_drains_outbox_and_two_devices_converge() {
        let cloud = FakeTransport(RefCell::new(FakeCloud::default()));
        let a = EventStore::open_in_memory().unwrap();
        let b = EventStore::open_in_memory().unwrap();

        a.insert_encounter(&TokenEncounter::new("ja", "黙秘", None)).unwrap();
        a.insert_encounter(&TokenEncounter::new("ja", "黙秘", None)).unwrap();
        b.insert_action(&LearningAction::flagged("ja", "容疑者", None)).unwrap();

        let s1 = run_sync(&a, &cloud).unwrap();
        assert_eq!(s1.pushed, 2);
        run_sync(&b, &cloud).unwrap();
        let s3 = run_sync(&a, &cloud).unwrap();
        assert!(s3.pulled >= 1, "A must pull B's flag");

        // Outbox fully drained on both devices.
        assert!(a.pending_encounters(10).unwrap().is_empty());
        assert!(b.pending_actions(10).unwrap().is_empty());

        let id = |e: &TokenEncounter| Some(e.surface.clone());
        assert_eq!(
            savi_core::vocab::report(&a, "ja", id).unwrap(),
            savi_core::vocab::report(&b, "ja", id).unwrap(),
            "devices must converge to the same projection",
        );
    }

    #[test]
    fn run_sync_is_a_noop_when_nothing_pending_or_new() {
        let cloud = FakeTransport(RefCell::new(FakeCloud::default()));
        let store = EventStore::open_in_memory().unwrap();
        let summary = run_sync(&store, &cloud).unwrap();
        assert_eq!(summary, SyncSummary { pushed: 0, pulled: 0 });
    }
}
