use super::{
    evidence_version, phrase_occurs, KnowledgeEntry, KnowledgeSnapshot,
};
use crate::watch_review::WatchItem;

#[test]
fn saved_focus_matching_respects_script_and_word_boundaries() {
    assert!(phrase_occurs("また準備に手間取った", "手間取る", "ja") == false);
    assert!(phrase_occurs("また準備に手間取った", "準備", "ja"));
    assert!(!phrase_occurs("気がする", "気", "ja"));
    assert!(phrase_occurs("Estoy en casa.", "en casa", "es"));
    assert!(!phrase_occurs("Tienen casas grandes.", "en casa", "es"));
    assert!(phrase_occurs("I saw a dog", "a", "en"));
}

fn item(lang: &str) -> WatchItem {
    WatchItem {
        bookmarked: None,
        text_timing: "timed".into(),
        learning_point: None,
        id: "one".into(),
        lang: lang.into(),
        episode_id: "episode".into(),
        show: "Show".into(),
        episode_title: "Episode".into(),
        line_start_ms: 0,
        line_end_ms: 1,
        line_text: "準備に手間取った".into(),
        focus: "手間取る".into(),
        meaning: "take time".into(),
        reason: "useful".into(),
        kind: "hover".into(),
        created_at_ms: 1,
        due_at_ms: 2,
        dismissed: false,
        state: "scheduled".into(),
        context: vec![],
        learning_kind: "vocabulary".into(),
        schedule: None,
        admitted_at_ms: None,
        feedback: None,
    }
}

fn snapshot(observed_at_ms: i64) -> KnowledgeSnapshot {
    KnowledgeSnapshot {
        lang: "ja".into(),
        observed_at_ms,
        entries: vec![KnowledgeEntry {
            text: "準備".into(),
            method: "explicit expression".into(),
            interval_days: 60,
            suspended: false,
            reviewed: true,
        }],
    }
}

#[test]
fn evidence_version_tracks_content_without_churning_on_snapshot_time() {
    let first = snapshot(1);
    let later = snapshot(2);
    let base = vec![item("ja")];
    let a = evidence_version(1, 2, Some(&first), "complete", "ja", &base);
    let b = evidence_version(1, 2, Some(&later), "complete", "ja", &base);
    assert_eq!(a, b, "unchanged Anki content should keep cached decisions");

    let mut graded = base.clone();
    graded[0].schedule = Some(savi_core::review::PairState {
        stability: f64::NAN,
        difficulty: 5.0,
        anchor_ms: 3,
        reviews: 1,
    });
    let changed =
        evidence_version(1, 2, Some(&later), "complete", "ja", &graded);
    assert_ne!(
        a, changed,
        "a review outcome must invalidate related decisions"
    );

    let unrelated = vec![item("es")];
    assert_eq!(
        evidence_version(1, 2, Some(&later), "complete", "ja", &unrelated),
        evidence_version(1, 2, Some(&later), "complete", "ja", &[]),
    );
}
