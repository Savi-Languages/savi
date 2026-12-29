use super::*;

#[test]
fn word_event_insert_is_idempotent_on_id() {
    let store = EventStore::open_in_memory().unwrap();
    let ev = heard_at("ja", "黙秘", 1000);
    store.insert_word_event(&ev).unwrap();
    store.insert_word_event(&ev).unwrap(); // replay must be a no-op
    assert_eq!(store.count_word_events("ja", "黙秘").unwrap(), 1);
}

#[test]
fn untracked_lemma_has_no_bucket() {
    let store = EventStore::open_in_memory().unwrap();
    assert_eq!(store.bucket_of("ja", "未知").unwrap(), None);
}

#[test]
fn first_exposure_lands_in_bucket_new() {
    let store = EventStore::open_in_memory().unwrap();
    store
        .insert_word_event(&heard_at("ja", "黙秘", 1000))
        .unwrap();
    assert_eq!(store.bucket_of("ja", "黙秘").unwrap(), Some(Bucket::New));
}

#[test]
fn second_exposure_moves_to_word_box() {
    let store = EventStore::open_in_memory().unwrap();
    store
        .insert_word_event(&heard_at("ja", "黙秘", 1000))
        .unwrap();
    store
        .insert_word_event(&heard_at("ja", "黙秘", 2000))
        .unwrap();
    assert_eq!(
        store.bucket_of("ja", "黙秘").unwrap(),
        Some(Bucket::WordBox)
    );
}

#[test]
fn flagged_on_first_encounter_goes_straight_to_word_box() {
    let store = EventStore::open_in_memory().unwrap();
    store
        .insert_word_event(&flagged_at("ja", "容疑者", 1000))
        .unwrap();
    assert_eq!(
        store.bucket_of("ja", "容疑者").unwrap(),
        Some(Bucket::WordBox)
    );
}

#[test]
fn mature_anki_seed_is_known_young_is_word_box() {
    let store = EventStore::open_in_memory().unwrap();
    store
        .insert_word_event(&seed_at("ja", "承認", MATURE_INTERVAL_DAYS, 1000))
        .unwrap();
    store
        .insert_word_event(&seed_at(
            "ja",
            "弊社",
            MATURE_INTERVAL_DAYS - 1,
            1000,
        ))
        .unwrap();
    assert_eq!(store.bucket_of("ja", "承認").unwrap(), Some(Bucket::Known));
    assert_eq!(
        store.bucket_of("ja", "弊社").unwrap(),
        Some(Bucket::WordBox)
    );
}

#[test]
fn marked_known_wins_over_older_flag_and_later_flag_redemotes() {
    let store = EventStore::open_in_memory().unwrap();
    store
        .insert_word_event(&flagged_at("ja", "取締役", 1000))
        .unwrap();
    store
        .insert_word_event(&marked_known_at("ja", "取締役", 2000))
        .unwrap();
    assert_eq!(
        store.bucket_of("ja", "取締役").unwrap(),
        Some(Bucket::Known)
    );

    // The user flags it again later — their latest signal wins.
    store
        .insert_word_event(&flagged_at("ja", "取締役", 3000))
        .unwrap();
    assert_eq!(
        store.bucket_of("ja", "取締役").unwrap(),
        Some(Bucket::WordBox)
    );
}

#[test]
fn exposures_after_known_do_not_demote() {
    let store = EventStore::open_in_memory().unwrap();
    store
        .insert_word_event(&marked_known_at("ja", "続ける", 1000))
        .unwrap();
    for t in 0..10 {
        store
            .insert_word_event(&heard_at("ja", "続ける", 2000 + t))
            .unwrap();
    }
    assert_eq!(
        store.bucket_of("ja", "続ける").unwrap(),
        Some(Bucket::Known)
    );
}

#[test]
fn anki_reimport_maturation_flows_to_known() {
    let store = EventStore::open_in_memory().unwrap();
    store
        .insert_word_event(&seed_at("ja", "黙秘", 5, 1000))
        .unwrap();
    assert_eq!(
        store.bucket_of("ja", "黙秘").unwrap(),
        Some(Bucket::WordBox)
    );

    // Re-import a month later: the card matured.
    store
        .insert_word_event(&seed_at(
            "ja",
            "黙秘",
            MATURE_INTERVAL_DAYS + 10,
            2000,
        ))
        .unwrap();
    assert_eq!(store.bucket_of("ja", "黙秘").unwrap(), Some(Bucket::Known));
}

#[test]
fn bucket_report_partitions_and_excludes_known() {
    let store = EventStore::open_in_memory().unwrap();
    // New: one exposure.
    store
        .insert_word_event(&heard_at("ja", "黙秘", 1000))
        .unwrap();
    // WordBox: two exposures.
    store
        .insert_word_event(&heard_at("ja", "容疑者", 1000))
        .unwrap();
    store
        .insert_word_event(&heard_at("ja", "容疑者", 5000))
        .unwrap();
    // Known: must not appear.
    store
        .insert_word_event(&marked_known_at("ja", "承認", 1000))
        .unwrap();
    store
        .insert_word_event(&heard_at("ja", "承認", 2000))
        .unwrap();

    let report = store.bucket_report("ja").unwrap();
    assert_eq!(
        report.new,
        vec![LemmaSummary {
            lemma: "黙秘".into(),
            exposures: 1,
            exposure_days: 1,
            last_seen_ms: 1000,
            graduation_candidate: false,
        }]
    );
    assert_eq!(
        report.word_box,
        vec![LemmaSummary {
            lemma: "容疑者".into(),
            exposures: 2,
            exposure_days: 1, // both exposures fall on the same epoch day
            last_seen_ms: 5000,
            graduation_candidate: false,
        }]
    );
}

#[test]
fn bucket_report_is_language_scoped_and_recency_sorted() {
    let store = EventStore::open_in_memory().unwrap();
    store
        .insert_word_event(&heard_at("ja", "黙秘", 1000))
        .unwrap();
    store
        .insert_word_event(&heard_at("es", "sospechoso", 9000))
        .unwrap();
    // Two new ja lemmas, later one first.
    store
        .insert_word_event(&heard_at("ja", "弊社", 8000))
        .unwrap();

    let report = store.bucket_report("ja").unwrap();
    let lemmas: Vec<&str> =
        report.new.iter().map(|s| s.lemma.as_str()).collect();
    assert_eq!(lemmas, vec!["弊社", "黙秘"]);
    assert!(report.word_box.is_empty());
}

#[test]
fn flagged_only_lemma_reports_zero_exposures_with_flag_time_as_last_seen() {
    let store = EventStore::open_in_memory().unwrap();
    store
        .insert_word_event(&flagged_at("ja", "黙秘", 4000))
        .unwrap();

    let report = store.bucket_report("ja").unwrap();
    assert_eq!(
        report.word_box,
        vec![LemmaSummary {
            lemma: "黙秘".into(),
            exposures: 0,
            exposure_days: 0,
            last_seen_ms: 4000,
            graduation_candidate: false,
        }]
    );
}

// ── Graduation candidacy (M3) ─────────────────────────────────────────

#[test]
fn five_distinct_exposure_days_make_a_word_box_lemma_a_candidate() {
    let store = EventStore::open_in_memory().unwrap();
    for day in 0..GRADUATION_EXPOSURE_DAYS as i64 {
        store
            .insert_word_event(&heard_at(
                "ja",
                "黙秘",
                day * DAY_MS + 3_600_000,
            ))
            .unwrap();
    }

    let report = store.bucket_report("ja").unwrap();
    assert_eq!(report.word_box.len(), 1);
    let entry = &report.word_box[0];
    assert_eq!(entry.exposure_days, GRADUATION_EXPOSURE_DAYS);
    assert!(entry.graduation_candidate);
    // Candidacy never auto-graduates: bucket stays WordBox until the
    // user's one-tap confirm writes marked_known.
    assert_eq!(
        store.bucket_of("ja", "黙秘").unwrap(),
        Some(Bucket::WordBox)
    );
}

#[test]
fn same_day_repeats_count_one_exposure_day() {
    let store = EventStore::open_in_memory().unwrap();
    for hour in 0..6 {
        store
            .insert_word_event(&heard_at("ja", "容疑者", hour * 3_600_000))
            .unwrap();
    }

    let report = store.bucket_report("ja").unwrap();
    let entry = &report.word_box[0];
    assert_eq!(entry.exposures, 6);
    assert_eq!(entry.exposure_days, 1);
    assert!(!entry.graduation_candidate);
}

#[test]
fn four_days_is_not_yet_a_candidate() {
    let store = EventStore::open_in_memory().unwrap();
    for day in 0..(GRADUATION_EXPOSURE_DAYS as i64 - 1) {
        store
            .insert_word_event(&heard_at("ja", "弊社", day * DAY_MS))
            .unwrap();
    }

    let report = store.bucket_report("ja").unwrap();
    assert!(!report.word_box[0].graduation_candidate);
    assert_eq!(
        report.word_box[0].exposure_days,
        GRADUATION_EXPOSURE_DAYS - 1
    );
}

// ── New model: encounters + actions through the EventLog seam ─────────
