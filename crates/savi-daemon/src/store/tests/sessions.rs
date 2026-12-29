use super::*;

#[test]
fn sessions_drain_and_mark_synced_clears_the_outbox() {
    let store = EventStore::open_in_memory().unwrap();
    store
        .outbox(None)
        .insert_session(&a_session("s1", ActivityKind::Watch, 1_000))
        .unwrap();
    store
        .outbox(None)
        .insert_session(&a_session("s2", ActivityKind::Listen, 2_000))
        .unwrap();

    let pending = store.outbox(None).pending_sessions(100).unwrap();
    assert_eq!(pending.len(), 2);
    // Every field must survive the round-trip, including the capture-time
    // offset — it can never be reconstructed later.
    assert_eq!(pending[0].kind, ActivityKind::Watch);
    assert_eq!(pending[0].tz_offset_min, -180);
    assert_eq!(pending[0].source.as_deref(), Some("watch:netflix:80209013"));
    assert_eq!(pending[0].engaged_ms, 60_000);

    store
        .outbox(None)
        .mark_sessions_synced(
            &pending.iter().map(|s| s.id.clone()).collect::<Vec<_>>(),
        )
        .unwrap();
    assert!(store.outbox(None).pending_sessions(100).unwrap().is_empty());
}

#[test]
fn inserting_the_same_session_twice_credits_it_once() {
    // A session carries minutes of credit, so a retried write that
    // double-inserted would inflate every downstream stat.
    let store = EventStore::open_in_memory().unwrap();
    let s = a_session("dup", ActivityKind::Relisten, 1_000);
    store.outbox(None).insert_session(&s).unwrap();
    store.outbox(None).insert_session(&s).unwrap();
    assert_eq!(store.outbox(None).pending_sessions(100).unwrap().len(), 1);
}

#[test]
fn sessions_between_is_half_open_and_lang_scoped() {
    let store = EventStore::open_in_memory().unwrap();
    store
        .outbox(None)
        .insert_session(&a_session("s1", ActivityKind::Watch, 1_000))
        .unwrap();
    let mut ja = a_session("s2", ActivityKind::Watch, 2_000);
    ja.lang = "ja".into();
    store.outbox(None).insert_session(&ja).unwrap();

    assert_eq!(store.sessions_between(None, 0, 10_000).unwrap().len(), 2);
    assert_eq!(
        store.sessions_between(Some("es"), 0, 10_000).unwrap().len(),
        1
    );
    // from inclusive, to exclusive.
    let clipped = store.sessions_between(None, 1_000, 2_000).unwrap();
    assert_eq!(clipped.len(), 1);
    assert_eq!(clipped[0].id, "s1");
}
