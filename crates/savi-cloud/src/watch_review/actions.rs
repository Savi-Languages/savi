use super::{
    target_parent, ApiError, ApiResult, AppState, Arc, AuthUser, Deserialize,
    Json, Path, State, StatusCode, WatchAction, WatchItem,
};

pub(crate) fn records_knowledge(
    item: &WatchItem,
    action: &WatchAction,
) -> bool {
    // Keep the rating on malformed legacy captures. Their NUL-bearing
    // keys cannot represent a word in PostgreSQL text or text[] columns.
    // Stripping the NUL would mark a different word as known.
    matches!(
        action.action.as_str(),
        "already_known" | "learn" | "undo_known"
    ) && item.learning_kind == "vocabulary"
        && !item.lang.contains('\0')
        && !item.focus.contains('\0')
        && item.learning_point.as_ref().is_none_or(|p| {
            !p.term.contains('\0')
                && !p.id.contains('\0')
                && p.forms.iter().all(|f| !f.contains('\0'))
        })
}

/// Explicit knowledge corrections also feed the shared word projection, with
/// the SAME durable action ID and timestamp. Store writes both atomically.
pub fn word_action(
    item: &WatchItem,
    action: &WatchAction,
) -> Option<savi_core::encounter::LearningAction> {
    if !records_knowledge(item, action) || item.focus.trim().is_empty() {
        return None;
    }
    let lemma = item
        .learning_point
        .as_ref()
        .map(|p| p.term.as_str())
        .unwrap_or(item.focus.trim());
    let mut event = match action.action.as_str() {
        "already_known" => savi_core::encounter::LearningAction::marked_known(
            &item.lang, lemma,
        ),
        "learn" | "undo_known" => {
            savi_core::encounter::LearningAction::flagged(
                &item.lang, lemma, None,
            )
        }
        _ => return None,
    };
    event.id = action.id.to_string();
    event.source = Some(format!("watch-review:{}", item.id));
    event.occurred_at_ms = action.at_ms;
    event.created_at_ms = action.at_ms;
    Some(event)
}

/// Immutable actions project over the original record. Archive is a visibility
/// flag so restore preserves both the admission state and retrieval schedule.
pub fn apply_action(
    item: &mut WatchItem,
    action: &WatchAction,
) -> Result<(), &'static str> {
    match action.action.as_str() {
        "save_bookmark" => item.bookmarked = Some(true),
        "remove_bookmark" => item.bookmarked = Some(false),
        "dismiss" => item.dismissed = true,
        "restore" => item.dismissed = false,
        "already_known" | "too_hard" | "interesting" => {
            item.feedback = Some(action.action.clone());
            item.state = if action.action == "too_hard" {
                "candidate"
            } else {
                "bookmark"
            }
            .into();
            item.dismissed = false;
        }
        "bookmark" | "candidate" => {
            item.state = action.action.clone();
            item.dismissed = false;
        }
        "undo_known" => {
            if item.feedback.as_deref() != Some("already_known") {
                return Err("Only a known confirmation can be undone");
            }
            item.feedback = None;
            item.state = if item.admitted_at_ms.is_some() {
                "scheduled"
            } else {
                "candidate"
            }
            .into();
        }
        "learn" => {
            item.feedback = None;
            item.dismissed = false;
            item.state = "scheduled".into();
            item.due_at_ms = action.at_ms;
            item.admitted_at_ms = Some(action.at_ms);
        }
        "admit" => {
            if item.state != "scheduled" {
                item.state = "scheduled".into();
                item.due_at_ms = action.at_ms;
                item.admitted_at_ms = Some(action.at_ms);
            }
            item.dismissed = false;
        }
        "listening" => {
            // Explicit learner feedback, never guessed from hover duration.
            item.learning_kind = "listening".into();
            if item.state != "scheduled" {
                item.state = "candidate".into();
            }
        }
        "episode_again" | "episode_hard" | "episode_good" | "episode_easy" => {
            if item.dismissed {
                return Err("Restore this item before reviewing it");
            }
            // The learner explicitly chose this episode and rated this item.
            // Automatic admissions retain their separate daily budget.
            if item.state != "scheduled" {
                item.state = "scheduled".into();
                item.admitted_at_ms = Some(action.at_ms);
            }
            item.feedback = None;
            let mut grade = action.clone();
            grade.action =
                action.action.strip_prefix("episode_").unwrap().into();
            apply_action(item, &grade)?;
        }
        "again" | "hard" | "good" | "easy" => {
            if item.state != "scheduled" || item.dismissed {
                return Err("Admit this item before grading it");
            }
            let grade = match action.action.as_str() {
                "again" => 1,
                "hard" => 2,
                "good" => 3,
                _ => 4,
            };
            let memory = savi_core::review::grade_sentence(
                item.schedule,
                grade,
                action.at_ms,
            );
            item.due_at_ms = if grade == 1 {
                action.at_ms + 600_000
            } else {
                savi_core::review::due_at_ms(&memory)
            };
            item.schedule = Some(memory);
        }
        _ => return Err("Unknown review action"),
    }
    Ok(())
}

pub(super) const SELECTED_REASON: &str =
    "You selected this as another unfamiliar word or \
                               expression in the sentence.";

pub fn fold_actions(items: &mut [WatchItem], actions: &[WatchAction]) {
    // Older selections copied the source word's point. On reads and
    // retries the store keeps that original payload and replays its grades.
    // Preserve exact forms linked later by the vocabulary reconciler.
    for item in items.iter_mut() {
        if item.kind == "learn"
            && item.reason == SELECTED_REASON
            && item.learning_point.as_ref().is_some_and(|point| {
                let focus = item.focus.trim();
                point.term != focus && !point.forms.iter().any(|f| f == focus)
            })
        {
            item.learning_point = None;
        }
    }
    for action in actions {
        if let Some(item) = items.iter_mut().find(|i| i.id == action.item_id) {
            let _ = apply_action(item, action);
        }
    }
}

const ALREADY_KNOWN: &str = "This word is already marked known";

// Match the shelf's per-language known-focus filter across cues. The
// learner can still undo a known decision or save the line independently.
fn check_known(
    item: &WatchItem,
    items: &[WatchItem],
) -> Result<(), &'static str> {
    let focus = item.focus.trim();
    if item.learning_kind == "vocabulary"
        && !focus.is_empty()
        && items.iter().any(|other| {
            other.lang == item.lang
                && other.focus.trim() == focus
                && other.feedback.as_deref() == Some("already_known")
        })
    {
        return Err(ALREADY_KNOWN);
    }
    Ok(())
}

pub(crate) fn is_grade(action: &str) -> bool {
    matches!(
        action.strip_prefix("episode_").unwrap_or(action),
        "again" | "hard" | "good" | "easy"
    )
}

pub(crate) fn action_already_applied(
    item: &WatchItem,
    items: &[WatchItem],
    actions: &[WatchAction],
    action: &WatchAction,
) -> Result<bool, &'static str> {
    let old = actions.iter().find(|a| a.id == action.id);
    if old.is_some_and(|receipt| {
        receipt.item_id != action.item_id || receipt.action != action.action
    }) {
        return Err("Action ID already used for a different action");
    }
    // A delayed offline grade cannot undo a newer Known decision. An
    // accepted receipt is still valid and must never grade the item twice.
    // Keep this check out of apply_action so old history replays unchanged.
    if old.is_none() && is_grade(&action.action) {
        check_known(item, items)?;
    }
    if action.action == "admit" && item.state == "scheduled" && !item.dismissed
    {
        // A newer Known decision can hide even a previously accepted
        // admission. Do not report it as active on a retry.
        check_known(item, items)?;
        return Ok(true);
    }
    Ok(old.is_some())
}

pub fn check_admission(
    items: &[WatchItem],
    actions: &[WatchAction],
    action: &WatchAction,
    daily_limit: usize,
) -> Result<(), &'static str> {
    let discovery = items
        .iter()
        .any(|i| i.id == action.item_id && i.kind == "discovery");
    if action.action != "admit"
        && !(discovery
            && matches!(
                action.action.as_str(),
                "episode_good"
                    | "episode_again"
                    | "episode_hard"
                    | "episode_easy"
            ))
    {
        return Ok(());
    }
    if let Some(candidate) = items.iter().find(|i| i.id == action.item_id) {
        if action.action == "admit" {
            check_known(candidate, items)?;
        }
        if candidate.state == "scheduled" {
            return Ok(());
        }
        let focus: String = candidate
            .focus
            .split_whitespace()
            .collect::<String>()
            .to_lowercase();
        if !focus.is_empty()
            && items.iter().any(|other| {
                other.id != candidate.id
                    && !other.dismissed
                    && other.state == "scheduled"
                    && other.lang == candidate.lang
                    && other.learning_kind == candidate.learning_kind
                    && other
                        .focus
                        .split_whitespace()
                        .collect::<String>()
                        .to_lowercase()
                        == focus
                    && other.meaning.trim() == candidate.meaning.trim()
            })
        {
            return Err(
                "This learning point is already in review. Keep this context \
                 as \
                     a bookmark.",
            );
        }
    }
    let start = action.at_ms.div_euclid(86_400_000) * 86_400_000;
    let admissions = actions
        .iter()
        .filter(|a| {
            (a.action == "admit"
                || (discovery
                    && matches!(
                        a.action.as_str(),
                        "episode_good"
                            | "episode_again"
                            | "episode_hard"
                            | "episode_easy"
                    )
                    && items.iter().any(|i| {
                        i.id == a.item_id && i.admitted_at_ms == Some(a.at_ms)
                    })))
                && a.at_ms >= start
                && a.at_ms < start + 86_400_000
                && items.iter().any(|i| {
                    i.id == a.item_id && (i.kind == "discovery") == discovery
                })
        })
        .count();
    // Discovery candidates cannot bypass their automatic allowance through an
    // episode grade. Existing scheduled reviews are handled above and are free.
    let limit = if discovery { 10 } else { daily_limit.min(20) };
    if admissions >= limit {
        return Err(if discovery {
            "Today's 10 extra discoveries are already admitted (resets at \
             00:00 \
                 UTC)."
        } else {
            "Daily hover admission limit reached. This moment remains saved \
             for \
                 later (resets at 00:00 UTC)."
        });
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rate {
    rating: String,
    history: Option<super::HistoryPrompt>,
    #[serde(default = "uuid::Uuid::new_v4")]
    action_id: uuid::Uuid,
}

pub async fn rate(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<Rate>,
) -> ApiResult<Json<WatchItem>> {
    if !matches!(
        b.rating.as_str(),
        "episode_again"
            | "episode_hard"
            | "episode_easy"
            | "episode_good"
            | "again"
            | "hard"
            | "good"
            | "easy"
            | "dismiss"
            | "restore"
            | "save_bookmark"
            | "remove_bookmark"
            | "bookmark"
            | "candidate"
            | "admit"
            | "learn"
            | "undo_known"
            | "listening"
            | "already_known"
            | "too_hard"
            | "interesting"
    ) {
        return Err(ApiError::bad_request("Unknown review action"));
    }
    if b.rating == "listening" {
        let source = target_parent(&s, &user, &id).await?;
        if source.text_timing == "untimed" {
            return Err(ApiError::bad_request(
                "Listening requires a timed source",
            ));
        }
        if source.learning_kind == "listening" {
            return Ok(Json(source));
        }
        let mut listening = source.clone();
        listening.bookmarked = Some(false);
        listening.id = format!("{}:listening", source.id);
        listening.state = "candidate".into();
        listening.learning_kind = "listening".into();
        listening.schedule = None;
        listening.admitted_at_ms = None;
        listening.dismissed = false;
        listening.due_at_ms = 8_000_000_000_000_000;
        listening.created_at_ms = savi_core::event::now_ms();
        listening.reason =
            "You understood the meaning but reported difficulty \
             hearing this line. Practice recognizing its sound."
                .into();
        return Ok(Json(s.store.watch_review_save(&user, listening).await?));
    }
    let limit = s
        .store
        .settings(&user)
        .await?
        .get("saviDailyAdmissions")
        .and_then(|r| r.value.as_u64())
        .unwrap_or(3)
        .min(20) as usize;
    let rating = b.rating.clone();
    let item = s
        .store
        .watch_review_action_with_history(
            &user,
            WatchAction {
                id: b.action_id,
                item_id: id,
                action: b.rating,
                at_ms: savi_core::event::now_ms(),
            },
            limit,
            b.history,
        )
        .await
        .map_err(|e| {
            let err = ApiError::new(StatusCode::CONFLICT, e.to_string());
            if err.message == ALREADY_KNOWN {
                err.at("watch.review", "watch_already_known")
            } else {
                err
            }
        })?
        .ok_or_else(|| {
            ApiError::new(StatusCode::NOT_FOUND, "Review item not found")
        })?;
    if matches!(rating.as_str(), "already_known" | "learn" | "undo_known") {
        s.deck_cache.invalidate_user(&user);
        s.deck_cache.invalidate_knowledge(&user);
    }
    Ok(Json(item))
}
