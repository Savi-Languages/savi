use super::*;

#[test]
fn offline_outbox_survives_restart_and_conflicting_retry() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("offline.db");
    let mut e = enc_at("es", "casa", 1000);
    let mut a = LearningAction::flagged("es", "casa", None);
    assert_ne!(a.id, e.id);
    {
        let store = EventStore::open(&path).unwrap();
        let queue = store.outbox(None);
        queue.insert_encounter(&e).unwrap();
        queue.insert_action(&a).unwrap();
        // The process exits without an upload or acknowledgement.
    }
    let store = EventStore::open(&path).unwrap();
    let queue = store.outbox(None);
    e.surface = "other".into();
    a.lemma = "other".into();
    queue.insert_encounter(&e).unwrap();
    queue.insert_action(&a).unwrap();
    let events = queue.pending_encounters(10).unwrap();
    let actions = queue.pending_actions(10).unwrap();
    assert_eq!((events.len(), actions.len()), (1, 1));
    assert_eq!(events[0].surface, "casa");
    assert_eq!(actions[0].lemma, "casa");
}

#[test]
fn insert_encounter_is_idempotent_on_id() {
    let store = EventStore::open_in_memory().unwrap();
    let e = enc_at("ja", "黙秘", 1000);
    store.outbox(None).insert_encounter(&e).unwrap();
    store.outbox(None).insert_encounter(&e).unwrap();
    let encs = savi_core::vocab::EventLog::encounters(&store, "ja").unwrap();
    assert_eq!(encs.len(), 1);
    assert_eq!(encs[0].surface, "黙秘");
}

#[test]
fn encounter_context_round_trips_through_store_and_outbox() {
    use savi_core::encounter::EncounterContext;

    let store = EventStore::open_in_memory().unwrap();
    let mut aided = enc_at("es", "gato", 1000);
    aided.encounter_context = EncounterContext::Glossed;
    store.outbox(None).insert_encounter(&aided).unwrap();
    let mut looked_up = enc_at("es", "perro", 2000);
    looked_up.encounter_context = EncounterContext::HoverGlossed;
    store.outbox(None).insert_encounter(&looked_up).unwrap();
    store
        .outbox(None)
        .insert_encounter(&enc_at("es", "casa", 3000))
        .unwrap();

    let encs = savi_core::vocab::EventLog::encounters(&store, "es").unwrap();
    assert_eq!(
        encs.iter()
            .map(|e| (e.surface.as_str(), e.encounter_context))
            .collect::<Vec<_>>(),
        vec![
            ("gato", EncounterContext::Glossed),
            ("perro", EncounterContext::HoverGlossed),
            ("casa", EncounterContext::Bare),
        ]
    );
    // The outbox read (what syncs to the cloud) carries the context too.
    let pending = store.outbox(None).pending_encounters(10).unwrap();
    assert_eq!(
        pending
            .iter()
            .filter(|e| e.encounter_context != EncounterContext::Bare)
            .count(),
        2
    );
}

#[test]
fn report_through_eventlog_partitions_and_excludes_known() {
    let store = EventStore::open_in_memory().unwrap();
    // New: one exposure.
    store
        .outbox(None)
        .insert_encounter(&enc_at("ja", "黙秘", 1000))
        .unwrap();
    // WordBox: two exposures.
    store
        .outbox(None)
        .insert_encounter(&enc_at("ja", "容疑者", 1000))
        .unwrap();
    store
        .outbox(None)
        .insert_encounter(&enc_at("ja", "容疑者", 5000))
        .unwrap();
    // Known via marked-known action: must not appear.
    let mut k = LearningAction::marked_known("ja", "承認");
    k.occurred_at_ms = 1000;
    store.outbox(None).insert_action(&k).unwrap();
    store
        .outbox(None)
        .insert_encounter(&enc_at("ja", "承認", 2000))
        .unwrap();

    // Identity lemmatizer (surface == lemma) keeps the test analyzer-free.
    let report =
        savi_core::vocab::report(&store, "ja", |e| Some(e.surface.clone()))
            .unwrap();
    assert_eq!(
        report
            .new
            .iter()
            .map(|s| s.lemma.as_str())
            .collect::<Vec<_>>(),
        vec!["黙秘"]
    );
    assert_eq!(
        report
            .word_box
            .iter()
            .map(|s| s.lemma.as_str())
            .collect::<Vec<_>>(),
        vec!["容疑者"]
    );
}

#[test]
fn actions_round_trip_through_eventlog_preserve_kind() {
    let store = EventStore::open_in_memory().unwrap();
    let seed = LearningAction::anki_seed("ja", "黙秘", 30, "Mining");
    store.outbox(None).insert_action(&seed).unwrap();
    let got = savi_core::vocab::EventLog::actions(&store, "ja").unwrap();
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].kind, ActionKind::AnkiSeed);
    assert_eq!(got[0].interval_days, Some(30));
}

// ── Outbox drain (push-only) ─────────────────────────────────────────

#[test]
fn pending_drains_and_mark_synced_clears_the_outbox() {
    let store = EventStore::open_in_memory().unwrap();
    store
        .outbox(None)
        .insert_encounter(&TokenEncounter::new("ja", "黙秘", None))
        .unwrap();
    store
        .outbox(None)
        .insert_action(&LearningAction::flagged("ja", "容疑者", None))
        .unwrap();

    let pe = store.outbox(None).pending_encounters(100).unwrap();
    let pa = store.outbox(None).pending_actions(100).unwrap();
    assert_eq!((pe.len(), pa.len()), (1, 1));

    store
        .outbox(None)
        .mark_encounters_synced(
            &pe.iter().map(|e| e.id.clone()).collect::<Vec<_>>(),
        )
        .unwrap();
    store
        .outbox(None)
        .mark_actions_synced(
            &pa.iter().map(|a| a.id.clone()).collect::<Vec<_>>(),
        )
        .unwrap();
    assert!(store
        .outbox(None)
        .pending_encounters(100)
        .unwrap()
        .is_empty());
    assert!(store.outbox(None).pending_actions(100).unwrap().is_empty());
}

#[test]
fn outbox_upgrades_partial_v10_without_assigning_legacy_rows() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("upgrade.db");
    {
        let store = EventStore::open(&path).unwrap();
        let session = a_session("local", ActivityKind::Listen, 500);
        store.outbox(None).insert_session(&session).unwrap();
        store
            .conn
            .execute_batch(
                "DROP INDEX idx_token_encounters_owner;
             DROP INDEX idx_learning_actions_owner;
             DROP INDEX idx_engagement_sessions_owner;
             ALTER TABLE token_encounters DROP COLUMN outbox_owner;
             ALTER TABLE engagement_sessions DROP COLUMN outbox_owner;
             UPDATE engagement_sessions SET sync_status='pending';
             PRAGMA user_version = 10;",
            )
            .unwrap();
    }
    let store = EventStore::open(&path).unwrap();
    let a = store.outbox(Some("alice"));
    assert!(a.pending_sessions(1).unwrap().is_empty());
    a.insert_session(&a_session("a", ActivityKind::Listen, 500))
        .unwrap();
    a.insert_action(&LearningAction::flagged("es", "hola", None))
        .unwrap();
    a.insert_encounter(&enc_at("es", "hola", 500)).unwrap();
    for table in [
        "learning_actions",
        "token_encounters",
        "engagement_sessions",
    ] {
        let sql =
            format!("SELECT count(*) FROM {table} WHERE sync_status='pending'");
        let legacy: i64 = store.conn.query_row(&sql, [], |r| r.get(0)).unwrap();
        assert_eq!(legacy, 0);
    }
    let local = store.outbox(None).pending_sessions(1).unwrap();
    assert_eq!(local[0].id, "local");
    assert_eq!(a.pending_sessions(1).unwrap()[0].id, "a");
}

#[test]
fn standalone_outbox_drains_rollback_writes_after_reopening() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("rollback.db");
    {
        let store = EventStore::open(&path).unwrap();
        store
            .conn
            .execute(
                "INSERT INTO engagement_sessions
             (id, kind, lang, engaged_ms, started_at_ms, ended_at_ms,
              tz_offset_min, created_at_ms, sync_status)
             VALUES
             ('rollback', 'watch', 'es', 1000, 0, 1000,
              0, 1000, 'pending')",
                [],
            )
            .unwrap();
    }
    let store = EventStore::open(&path).unwrap();
    assert!(store
        .outbox(Some("alice"))
        .pending_sessions(10)
        .unwrap()
        .is_empty());
    let local = store.outbox(None);
    assert_eq!(local.pending_sessions(10).unwrap()[0].id, "rollback");
    local.mark_sessions_synced(&["rollback".into()]).unwrap();
    assert!(local.pending_sessions(10).unwrap().is_empty());
}

#[test]
fn outbox_preserves_unowned_and_owned_rows_across_restarts() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("local.db");
    let add = |store: &EventStore, owner, id| {
        let outbox = store.outbox(owner);
        let s = a_session(id, ActivityKind::Watch, 1_000);
        outbox.insert_session(&s).unwrap();
        outbox.insert_encounter(&enc_at("ja", id, 1_000)).unwrap();
        let action = LearningAction::flagged("ja", id, None);
        outbox.insert_action(&action).unwrap();
    };
    {
        let store = EventStore::open(&path).unwrap();
        add(&store, None, "offline");
        add(&store, Some("a"), "alice");
        add(&store, Some("b"), "bob");
    }
    let store = EventStore::open(&path).unwrap();
    for (owner, id) in
        [(None, "offline"), (Some("a"), "alice"), (Some("b"), "bob")]
    {
        let outbox = store.outbox(owner);
        let sessions = outbox.pending_sessions(10).unwrap();
        let words = outbox.pending_encounters(10).unwrap();
        let actions = outbox.pending_actions(10).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(words.len(), 1);
        assert_eq!(actions.len(), 1);
        assert_eq!(sessions[0].id, id);
        assert_eq!(words[0].surface, id);
        assert_eq!(actions[0].lemma, id);
    }
}
