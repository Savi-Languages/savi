use super::*;

#[test]
fn a_v5_database_upgrades_to_the_head_without_losing_rows() {
    // Real installs upgrade in place; a migration that dropped existing
    // encounters would destroy capture history that only exists locally
    // until it drains.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("events.db");
    {
        let store = EventStore::open(&path).unwrap();
        store
            .outbox(None)
            .insert_encounter(&TokenEncounter::new("es", "gato", None))
            .unwrap();
        // Rewind to v5 so the next open replays 6 and 7.
        store
            .conn
            .execute_batch(
                "DROP TABLE engagement_sessions;
                 ALTER TABLE token_encounters DROP COLUMN gloss;
                 PRAGMA user_version = 5;",
            )
            .unwrap();
    }

    let upgraded = EventStore::open(&path).unwrap();
    let version: i64 = upgraded
        .conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version, 11);
    assert_eq!(
        upgraded.outbox(None).pending_encounters(100).unwrap().len(),
        1,
        "history survived"
    );

    upgraded
        .outbox(None)
        .insert_session(&a_session("s1", ActivityKind::Flashcard, 1_000))
        .unwrap();
    assert_eq!(
        upgraded.outbox(None).pending_sessions(100).unwrap().len(),
        1
    );
    let table = "token_encounters";
    assert!(column_exists(&upgraded.conn, table, "gloss").unwrap());
    assert!(column_exists(
        &upgraded.conn,
        "token_encounters",
        "hover_dwell_ms"
    )
    .unwrap());
}

#[test]
fn a_v8_database_gains_the_hover_dwell_column_without_losing_rows() {
    // The dwell column is what lets Level 2 tell a deliberate lookup from
    // a twitch of the mouse. Existing rows must arrive on the far side
    // with a NULL dwell — NOT a zero — because NULL is what keeps them on
    // their original scheduling treatment.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("events.db");
    {
        let store = EventStore::open(&path).unwrap();
        let mut e = TokenEncounter::new("es", "nube", None);
        e.encounter_context =
            savi_core::encounter::EncounterContext::HoverGlossed;
        store.outbox(None).insert_encounter(&e).unwrap();
        store
            .conn
            .execute_batch(
                "ALTER TABLE token_encounters DROP COLUMN hover_dwell_ms;
                 PRAGMA user_version = 8;",
            )
            .unwrap();
    }

    let upgraded = EventStore::open(&path).unwrap();
    let version: i64 = upgraded
        .conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version, 11);
    let encounters =
        savi_core::vocab::EventLog::encounters(&upgraded, "es").unwrap();
    assert_eq!(encounters.len(), 1, "history survived");
    assert_eq!(
        encounters[0].hover_dwell_ms, None,
        "history claims no dwell"
    );
}

#[test]
fn a_database_left_at_sv20s_version_6_still_gets_engagement_sessions() {
    // SV-20 and SV-21 both shipped a `user_version = 6` on unmerged
    // branches — SV-20's added the gloss column, SV-21's created
    // engagement_sessions. A dev machine that ran the SV-20 build sits at 6
    // WITH gloss and WITHOUT the table, so a naive `version < 7` step that
    // only added the column would strand it permanently.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("events.db");
    {
        let store = EventStore::open(&path).unwrap();
        store
            .outbox(None)
            .insert_encounter(&TokenEncounter::new("es", "gato", None))
            .unwrap();
        // Reconstruct exactly what SV-20's build left behind.
        store
            .conn
            .execute_batch(
                "DROP TABLE engagement_sessions; PRAGMA user_version = 6;",
            )
            .unwrap();
    }

    let upgraded = EventStore::open(&path).unwrap();
    let version: i64 = upgraded
        .conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version, 11);
    // The table is there despite step 6 having been "already applied"…
    upgraded
        .outbox(None)
        .insert_session(&a_session("s1", ActivityKind::Watch, 1_000))
        .unwrap();
    assert_eq!(
        upgraded.outbox(None).pending_sessions(100).unwrap().len(),
        1
    );
    // …and re-adding the existing gloss column didn't error.
    let table = "token_encounters";
    assert!(column_exists(&upgraded.conn, table, "gloss").unwrap());
    assert_eq!(
        upgraded.outbox(None).pending_encounters(100).unwrap().len(),
        1
    );
}

#[test]
fn speech_stats_survive_the_store_round_trip() {
    let store = EventStore::open_in_memory().unwrap();
    let mut s = a_session("s1", ActivityKind::Watch, 1_000);
    s.speaking_ms = Some(45_000);
    s.spoken_token_count = Some(120);
    s.gloss_mode = Some(savi_core::engagement::GlossMode::Glossed);
    store.outbox(None).insert_session(&s).unwrap();

    let drained = store.outbox(None).pending_sessions(100).unwrap();
    assert_eq!(drained[0].speaking_ms, Some(45_000));
    assert_eq!(drained[0].spoken_token_count, Some(120));
    assert_eq!(
        drained[0].gloss_mode,
        Some(savi_core::engagement::GlossMode::Glossed)
    );

    // A stats-less session stays NULL, not zero — absence must survive too.
    store
        .outbox(None)
        .insert_session(&a_session("s2", ActivityKind::Flashcard, 2_000))
        .unwrap();
    let all = store.sessions_between(None, 0, 10_000).unwrap();
    let legacy = all.iter().find(|x| x.id == "s2").unwrap();
    assert_eq!(
        (
            legacy.speaking_ms,
            legacy.spoken_token_count,
            legacy.gloss_mode
        ),
        (None, None, None)
    );
}

#[test]
fn a_v7_database_gains_the_speech_columns_without_losing_rows() {
    // The SV-30 measured-WPM columns arrive on installs that already hold
    // sessions; the ALTERs must preserve them (NULL stats) and new inserts
    // must carry the fields.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("events.db");
    {
        let store = EventStore::open(&path).unwrap();
        store
            .outbox(None)
            .insert_session(&a_session("old", ActivityKind::Watch, 1_000))
            .unwrap();
        store
            .conn
            .execute_batch(
                "ALTER TABLE engagement_sessions DROP COLUMN speaking_ms;
                 ALTER TABLE engagement_sessions DROP COLUMN \
                  spoken_token_count;
                 ALTER TABLE engagement_sessions DROP COLUMN gloss_mode;
                 PRAGMA user_version = 7;",
            )
            .unwrap();
    }

    let upgraded = EventStore::open(&path).unwrap();
    let version: i64 = upgraded
        .conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version, 11);
    let rows = upgraded.outbox(None).pending_sessions(100).unwrap();
    assert_eq!(rows.len(), 1, "history survived");
    assert_eq!(
        rows[0].speaking_ms, None,
        "pre-upgrade rows read as stat-less"
    );

    let mut s = a_session("new", ActivityKind::Relisten, 2_000);
    s.speaking_ms = Some(30_000);
    s.spoken_token_count = Some(80);
    s.gloss_mode = Some(savi_core::engagement::GlossMode::Bare);
    upgraded.outbox(None).insert_session(&s).unwrap();
    let back = upgraded.outbox(None).pending_sessions(100).unwrap();
    assert_eq!(
        back.iter().find(|x| x.id == "new").unwrap().speaking_ms,
        Some(30_000)
    );
}
