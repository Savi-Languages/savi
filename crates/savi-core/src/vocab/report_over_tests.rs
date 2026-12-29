use super::*;
use crate::encounter::{LearningAction, TokenEncounter};

const DAY: i64 = DAY_MS;

fn enc(lang: &str, surface: &str, at_ms: i64) -> TokenEncounter {
    let mut e =
        TokenEncounter::new(lang, surface, Some("episode:e1:line:1".into()));
    e.occurred_at_ms = at_ms;
    e
}

/// Identity lemmatizer: surface IS the lemma. Keeps tests analyzer-free.
fn identity(e: &TokenEncounter) -> Option<String> {
    Some(e.surface.clone())
}

#[test]
fn first_exposure_new_second_word_box() {
    let r = report_over("ja", &[enc("ja", "黙秘", 1000)], &[], identity);
    assert_eq!(
        r.new.iter().map(|s| s.lemma.as_str()).collect::<Vec<_>>(),
        vec!["黙秘"]
    );
    assert!(r.word_box.is_empty());

    let encs = vec![enc("ja", "黙秘", 1000), enc("ja", "黙秘", 2000)];
    let r = report_over("ja", &encs, &[], identity);
    assert!(r.new.is_empty());
    assert_eq!(r.word_box.len(), 1);
    assert_eq!(r.word_box[0].exposures, 2);
}

#[test]
fn lemmatizer_folds_surface_variants() {
    // 話す and 話した are different surfaces of one lemma → 2 exposures.
    let encs = vec![enc("ja", "話す", 1000), enc("ja", "話した", 2000)];
    let r = report_over("ja", &encs, &[], |_e| Some("話す".to_string()));
    assert!(r.new.is_empty());
    assert_eq!(r.word_box.len(), 1);
    assert_eq!(r.word_box[0].lemma, "話す");
    assert_eq!(r.word_box[0].exposures, 2);
}

#[test]
fn lemmatizer_none_drops_noise() {
    let encs = vec![enc("ja", "。", 1000), enc("ja", "黙秘", 2000)];
    let r = report_over("ja", &encs, &[], |e| {
        (e.surface != "。").then(|| e.surface.clone())
    });
    assert_eq!(
        r.new.iter().map(|s| s.lemma.as_str()).collect::<Vec<_>>(),
        vec!["黙秘"]
    );
}

#[test]
fn flagged_only_is_word_box_zero_exposures() {
    let mut a = LearningAction::flagged("ja", "黙秘", None);
    a.occurred_at_ms = 4000;
    let r = report_over("ja", &[], &[a], identity);
    assert_eq!(r.word_box.len(), 1);
    assert_eq!(r.word_box[0].exposures, 0);
    assert_eq!(r.word_box[0].last_seen_ms, 4000);
}

#[test]
fn inventory_keeps_known_words_the_report_drops() {
    // The exact gap `inventory_over` exists to close: `report_over` gives
    // exposure history but hides Known; `buckets_over` keeps Known but
    // carries no history. A word list needs both at once.
    let encs = vec![
        enc("ja", "黙秘", 1000),
        enc("ja", "黙秘", 1000 + DAY),
        enc("ja", "取締役", 2000),
    ];
    let known = {
        let mut a = LearningAction::marked_known("ja", "取締役");
        a.occurred_at_ms = 3000;
        a
    };

    let report = report_over("ja", &encs, &[known.clone()], identity);
    assert!(
        !report
            .new
            .iter()
            .chain(&report.word_box)
            .any(|s| s.lemma == "取締役"),
        "report_over hides Known by design"
    );

    let inv = inventory_over("ja", &encs, &[known], identity);
    let by_lemma: std::collections::HashMap<_, _> =
        inv.iter().map(|e| (e.lemma.as_str(), e)).collect();

    let toriShimariyaku = by_lemma["取締役"];
    assert_eq!(
        toriShimariyaku.bucket,
        Bucket::Known,
        "Known is present here"
    );
    assert_eq!(
        toriShimariyaku.exposures, 1,
        "…with its exposure history intact"
    );

    let mokuhi = by_lemma["黙秘"];
    assert_eq!(mokuhi.bucket, Bucket::WordBox);
    assert_eq!(mokuhi.exposures, 2);
    assert_eq!(mokuhi.exposure_days, 2, "two distinct UTC days");
    assert_eq!(mokuhi.last_seen_ms, 1000 + DAY);

    // Untracked lemmas are absent, exactly as in `buckets_over`.
    assert!(!by_lemma.contains_key("存在しない"));
}

#[test]
fn inventory_order_is_deterministic_across_runs() {
    // Paging depends on it: the same request must not shuffle rows that
    // tie on the sort key, and `aggregate` returns an unordered HashMap.
    let encs: Vec<_> = (0..40)
        .map(|i| enc("ja", &format!("語{i}"), 5_000))
        .collect();
    let a = inventory_over("ja", &encs, &[], identity);
    let b = inventory_over("ja", &encs, &[], identity);
    assert_eq!(a, b);
    assert_eq!(a.len(), 40);
}

#[test]
fn marked_known_excluded_and_later_flag_redemotes() {
    let flag = |at: i64| {
        let mut a = LearningAction::flagged("ja", "取締役", None);
        a.occurred_at_ms = at;
        a
    };
    let known = |at: i64| {
        let mut a = LearningAction::marked_known("ja", "取締役");
        a.occurred_at_ms = at;
        a
    };
    // Known after flag → excluded entirely.
    let r = report_over("ja", &[], &[flag(1000), known(2000)], identity);
    assert!(r.new.is_empty() && r.word_box.is_empty());
    // A later flag re-demotes → WordBox.
    let r = report_over(
        "ja",
        &[],
        &[flag(1000), known(2000), flag(3000)],
        identity,
    );
    assert_eq!(r.word_box.len(), 1);
}

#[test]
fn mature_anki_known_young_word_box() {
    let seed = |lemma: &str, days: i64| {
        let mut a = LearningAction::anki_seed("ja", lemma, days, "Mining");
        a.occurred_at_ms = 1000;
        a
    };
    let actions = vec![
        seed("承認", MATURE_INTERVAL_DAYS), // mature → Known (excluded)
        seed("弊社", MATURE_INTERVAL_DAYS - 1), // young  → WordBox
    ];
    let r = report_over("ja", &[], &actions, identity);
    assert_eq!(
        r.word_box
            .iter()
            .map(|s| s.lemma.as_str())
            .collect::<Vec<_>>(),
        vec!["弊社"]
    );
}

#[test]
fn language_scoped_and_recency_sorted() {
    let encs = vec![
        enc("ja", "黙秘", 1000),
        enc("es", "sospechoso", 9000),
        enc("ja", "弊社", 8000),
    ];
    let r = report_over("ja", &encs, &[], identity);
    assert_eq!(
        r.new.iter().map(|s| s.lemma.as_str()).collect::<Vec<_>>(),
        vec!["弊社", "黙秘"]
    );
    assert!(r.word_box.is_empty());
}

#[test]
fn distinct_day_graduation_candidacy() {
    let encs: Vec<_> = (0..GRADUATION_EXPOSURE_DAYS as i64)
        .map(|d| enc("ja", "黙秘", d * DAY + 3_600_000))
        .collect();
    let r = report_over("ja", &encs, &[], identity);
    assert_eq!(r.word_box.len(), 1);
    assert_eq!(r.word_box[0].exposure_days, GRADUATION_EXPOSURE_DAYS);
    assert!(r.word_box[0].graduation_candidate);

    // Same-day repeats count one day → no candidacy.
    let encs: Vec<_> =
        (0..6).map(|h| enc("ja", "容疑者", h * 3_600_000)).collect();
    let r = report_over("ja", &encs, &[], identity);
    assert_eq!(r.word_box[0].exposures, 6);
    assert_eq!(r.word_box[0].exposure_days, 1);
    assert!(!r.word_box[0].graduation_candidate);
}
