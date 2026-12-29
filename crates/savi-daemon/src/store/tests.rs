use super::*;

#[test]
fn insert_and_read_back_round_trip() {
    let store = EventStore::open_in_memory().unwrap();
    let ev = LearningEvent::new_heard("hola mundo", Some("Spotify".into()));
    store.insert(&ev).unwrap();

    let pending = store.pending_for_sync(10).unwrap();
    assert_eq!(pending, vec![ev]);
}

#[test]
fn pending_for_sync_returns_oldest_first_and_respects_limit() {
    let store = EventStore::open_in_memory().unwrap();
    let mut older = LearningEvent::new_heard("first", None);
    older.created_at_ms -= 1000;
    let newer = LearningEvent::new_heard("second", None);
    store.insert(&newer).unwrap();
    store.insert(&older).unwrap();

    let pending = store.pending_for_sync(1).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].text, "first");
}

#[test]
fn count_since_filters_by_time() {
    let store = EventStore::open_in_memory().unwrap();
    let ev = LearningEvent::new_heard("hola", None);
    store.insert(&ev).unwrap();

    assert_eq!(store.count_since(ev.created_at_ms - 1).unwrap(), 1);
    assert_eq!(store.count_since(ev.created_at_ms + 1).unwrap(), 0);
}

// ── Word events + bucket projections ─────────────────────────────────

fn heard_at(lang: &str, lemma: &str, at_ms: i64) -> WordEvent {
    let mut ev =
        WordEvent::heard(lang, lemma, Some("episode:e1:line:1".into()));
    ev.occurred_at_ms = at_ms;
    ev
}

fn flagged_at(lang: &str, lemma: &str, at_ms: i64) -> WordEvent {
    let mut ev =
        WordEvent::flagged(lang, lemma, Some("episode:e1:line:2".into()));
    ev.occurred_at_ms = at_ms;
    ev
}

fn seed_at(lang: &str, lemma: &str, interval: i64, at_ms: i64) -> WordEvent {
    let mut ev = WordEvent::anki_seed(lang, lemma, interval, "Mining");
    ev.occurred_at_ms = at_ms;
    ev
}

fn marked_known_at(lang: &str, lemma: &str, at_ms: i64) -> WordEvent {
    let mut ev = WordEvent::marked_known(lang, lemma);
    ev.occurred_at_ms = at_ms;
    ev
}

const DAY_MS: i64 = 86_400_000;

fn enc_at(lang: &str, surface: &str, at_ms: i64) -> TokenEncounter {
    let mut e =
        TokenEncounter::new(lang, surface, Some("episode:e1:line:1".into()));
    e.occurred_at_ms = at_ms;
    e
}

fn a_session(
    id: &str,
    kind: ActivityKind,
    started_at_ms: i64,
) -> EngagementSession {
    EngagementSession {
        id: id.into(),
        kind,
        lang: "es".into(),
        source: Some("watch:netflix:80209013".into()),
        engaged_ms: 60_000,
        started_at_ms,
        ended_at_ms: started_at_ms + 60_000,
        tz_offset_min: -180,
        speaking_ms: None,
        spoken_token_count: None,
        gloss_mode: None,
        created_at_ms: started_at_ms,
    }
}

mod migration;
mod outbox;
mod sessions;
mod vocabulary;
