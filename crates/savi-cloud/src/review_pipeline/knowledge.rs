use super::{hash, Analysis, Job, Knowledge, Point, Target, WatchItem};

pub fn item_for(job: &Job, t: &Target, at: i64) -> WatchItem {
    WatchItem {
        bookmarked: None,
        text_timing: job.line.text_timing.clone(),
        id: format!("knowledge:{}", hash(&t.point.id)),
        lang: job.line.lang.clone(),
        episode_id: job.line.episode_id.clone(),
        show: job.line.show.clone(),
        episode_title: job.line.episode_title.clone(),
        line_start_ms: job.line.line_start_ms,
        line_end_ms: job.line.line_end_ms,
        line_text: job.line.line_text.clone(),
        focus: t.point.term.clone(),
        meaning: t.point.meaning.clone(),
        reason: t.reason.clone(),
        kind: "hover".into(),
        created_at_ms: at,
        due_at_ms: at,
        dismissed: false,
        state: "candidate".into(),
        context: job.line.context.clone(),
        learning_kind: "vocabulary".into(),
        schedule: None,
        admitted_at_ms: None,
        feedback: None,
        learning_point: Some(t.point.clone()),
    }
}

pub fn admission(
    item: &WatchItem,
    rows: &[WatchItem],
    actions: &[crate::watch_review::WatchAction],
    limit: usize,
    now: i64,
) -> Option<crate::watch_review::WatchAction> {
    if item.state != "candidate" || item.dismissed || item.feedback.is_some() {
        return None;
    }
    let action = crate::watch_review::WatchAction {
        id: uuid::Uuid::new_v4(),
        item_id: item.id.clone(),
        action: "admit".into(),
        at_ms: now,
    };
    crate::watch_review::check_admission(rows, actions, &action, limit)
        .ok()
        .map(|_| action)
}

pub fn confirmed_item(item: &WatchItem) -> Knowledge {
    if let Some(p) = &item.learning_point {
        return known_record(p);
    }
    Knowledge {
        id: format!("legacy:{}", hash(&item.focus)),
        forms: vec![item.focus.trim().into()],
        meaning: item.meaning.clone(),
        source: "confirmed".into(),
        points: vec![],
    }
}

pub fn known_record(p: &Point) -> Knowledge {
    Knowledge {
        id: format!("known:{}", p.id),
        forms: p.forms.clone(),
        meaning: p.meaning.clone(),
        source: "confirmed".into(),
        points: vec![p.id.clone()],
    }
}

pub fn is_covered(p: &Point, knowledge: &[Knowledge]) -> bool {
    (word_decision(p, knowledge) == Some(true)
        || knowledge.iter().any(|k| {
            matches!(
                k.source.as_str(),
                "confirmed" | "established_prior_study" | "word_confirmed"
            ) && k.points.contains(&p.id)
        }))
        && !is_learning(p, knowledge)
}

fn word_decision(p: &Point, knowledge: &[Knowledge]) -> Option<bool> {
    let relevant = |k: &&Knowledge| {
        k.forms.iter().any(|f| f == &p.term || p.forms.contains(f))
    };
    // Compare the latest deliberate action across all matching aliases.
    knowledge
        .iter()
        .filter(relevant)
        .filter(|k| {
            matches!(k.source.as_str(), "word_learning" | "word_confirmed")
        })
        .max_by(|a, b| a.id.cmp(&b.id))
        .map(|k| k.source == "word_confirmed")
}

/// Word-level taps elsewhere in Savi share the same authority. The store feeds
/// only the latest deliberate action per lemma, including Review actions in
/// ordering, so an old offline tap cannot override a later scoped correction.
pub(crate) fn word_evidence(
    id: &str,
    lemma: &str,
    kind: &str,
    source: Option<&str>,
    occurred_at_ms: i64,
) -> Option<Knowledge> {
    if source.is_some_and(|s| s.starts_with("watch-review:")) {
        return None;
    }
    let known = match kind {
        "marked_known" | "target_dismissed_known" => true,
        "mined" | "flagged" => false,
        _ => return None,
    };
    Some(Knowledge {
        id: format!("word-action:{occurred_at_ms:020}:{id}"),
        forms: vec![lemma.into()],
        meaning: "Explicit word-level correction in Savi".into(),
        source: if known {
            "word_confirmed"
        } else {
            "word_learning"
        }
        .into(),
        points: vec![],
    })
}

/// Link only an exact, single existing vocabulary target in the same source
/// cue. Mixed targets or paraphrases stay untouched for manual inspection.
pub fn legacy_point(
    item: &WatchItem,
    job: &Job,
    analysis: &Analysis,
) -> Option<Point> {
    if item.learning_point.is_some()
        || item.learning_kind != "vocabulary"
        || item.lang != job.line.lang
        || item.episode_id.replace(':', "_")
            != job.line.episode_id.replace(':', "_")
        || item.line_start_ms != job.line.line_start_ms
        || item.line_text != job.line.line_text
    {
        return None;
    }
    let targets: Vec<_> = analysis
        .targets
        .iter()
        .filter(|t| t.point.forms.iter().any(|f| f == item.focus.trim()))
        .collect();
    (targets.len() == 1).then(|| targets[0].point.clone())
}

pub fn is_learning(p: &Point, knowledge: &[Knowledge]) -> bool {
    if let Some(known) = word_decision(p, knowledge) {
        return !known;
    }
    knowledge
        .iter()
        .any(|k| k.source == "learning" && k.points.contains(&p.id))
}

pub fn covered_target(t: &Target, knowledge: &[Knowledge]) -> bool {
    !is_learning(&t.point, knowledge)
        && (is_covered(&t.point, knowledge)
            || t.covered_by.as_ref().is_some_and(|id| {
                knowledge.iter().any(|k| {
                    &k.id == id
                        && matches!(
                            k.source.as_str(),
                            "confirmed"
                                | "established_prior_study"
                                | "word_confirmed"
                        )
                })
            }))
}

pub fn filter_known(items: &mut Vec<WatchItem>, knowledge: &[Knowledge]) {
    items.retain(|i| {
        i.learning_kind == "listening"
            || !i
                .learning_point
                .as_ref()
                .is_some_and(|p| is_covered(p, knowledge))
    });
}
