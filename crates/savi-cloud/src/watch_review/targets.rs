use super::{
    timed_review_ids, untimed_target_id, vocabulary, ApiError, ApiResult,
    AppState, Arc, AuthUser, Deserialize, Digest, Json, Path, ReviewScope,
    Sha256, State, StatusCode, WatchItem, SELECTED_REASON,
};

#[derive(Deserialize)]
pub struct TargetSelection {
    targets: Vec<SelectedTarget>,
}

#[derive(Deserialize)]
struct SelectedTarget {
    quote: String,
    focus: String,
}

// The due shelf can omit siblings whose ratings moved their reviews forward.
pub async fn saved_targets(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let parent = target_parent(&s, &user, &id).await?;
    let items = s
        .store
        .watch_review_scoped(&user, ReviewScope::Cue(&parent))
        .await?;
    let focuses: std::collections::BTreeSet<_> = items
        .iter()
        .filter(|i| {
            i.id != parent.id
                && !i.dismissed
                && i.state != "candidate"
                && i.learning_kind != "listening"
                && !i.focus.trim().is_empty()
        })
        .map(|i| i.focus.trim())
        .collect();
    Ok(Json(serde_json::json!({"focuses":focuses})))
}

pub(super) async fn target_parent(
    s: &AppState,
    user: &str,
    id: &str,
) -> ApiResult<WatchItem> {
    s.store
        .watch_review_scoped(user, ReviewScope::Id(id))
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| {
            ApiError::new(StatusCode::NOT_FOUND, "Review item not found")
        })
}

pub async fn add_targets(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(body): Json<TargetSelection>,
) -> ApiResult<Json<serde_json::Value>> {
    let parent = target_parent(&s, &user, &id).await?;
    if body.targets.is_empty()
        || body.targets.len() > 8
        || body.targets.iter().any(|t| {
            t.quote.trim().is_empty()
                || t.focus.trim().is_empty()
                || t.focus.len() > 512
                || !parent.line_text.contains(t.quote.trim())
        })
    {
        return Err(ApiError::bad_request(
            "Select up to eight words or phrases from this subtitle",
        ));
    }
    let existing = if parent.text_timing == "untimed" {
        s.store
            .watch_review_scoped(&user, ReviewScope::Cue(&parent))
            .await?
    } else {
        Vec::new()
    };
    let mut items = Vec::new();
    for target in body.targets {
        let focus = target.focus.trim();
        let same_focus = focus == parent.focus.trim();
        if same_focus
            && parent.text_timing != "untimed"
            && parent.kind != "bookmark"
        {
            items.push(parent.clone());
            continue;
        }
        let mut child = parent.clone();
        child.bookmarked = Some(false);
        child.id = if parent.text_timing == "untimed" {
            untimed_target_id(
                &existing,
                "learn",
                &parent.lang,
                &parent.episode_id,
                &parent.line_text,
                focus,
            )
        } else {
            timed_review_ids(
                s.store.as_ref(),
                &user,
                &parent.lang,
                &parent.episode_id,
                parent.line_start_ms,
                focus,
                "learn",
            )
            .await?
            .0
        };
        // Two old parents may each have their own copy of this target.
        // Use the same schedule as a direct save, without flagging it again.
        if same_focus && matches!(parent.kind.as_str(), "learn" | "refresh") {
            if let Some(saved) = existing.iter().find(|i| i.id == child.id) {
                items.push(saved.clone());
                continue;
            }
        }
        child.focus = focus.into();
        // Known and undo prefer the point's lemma over the selected focus.
        if !same_focus || parent.kind == "bookmark" {
            child.learning_point = None;
        }
        child.meaning = String::new();
        child.reason = SELECTED_REASON.into();
        child.kind = "learn".into();
        child.state = "scheduled".into();
        child.feedback = None;
        child.schedule = None;
        child.dismissed = false;
        child.learning_kind = vocabulary();
        child.created_at_ms = savi_core::event::now_ms();
        child.due_at_ms = child.created_at_ms;
        child.admitted_at_ms = Some(child.created_at_ms);
        let saved = s.store.watch_review_save(&user, child).await?;
        // Explicit unfamiliarity is learning evidence; it is not an incorrect
        // recall grade. Stable ID makes partially completed batch retries safe.
        let mut action = savi_core::encounter::LearningAction::flagged(
            &saved.lang,
            &saved.focus,
            Some(format!("watch-review:{}", saved.id)),
        );
        let digest = Sha256::digest(format!("watch-selected:{}", saved.id));
        action.id = uuid::Uuid::from_slice(&digest[..16]).unwrap().to_string();
        action.occurred_at_ms = saved.created_at_ms;
        action.created_at_ms = saved.created_at_ms;
        crate::routes::ingest(
            &s,
            &user,
            savi_core::sync::EventBatch {
                actions: vec![action],
                ..Default::default()
            },
        )
        .await?;
        if !items.iter().any(|i: &WatchItem| i.id == saved.id) {
            items.push(saved);
        }
    }
    Ok(Json(serde_json::json!({"items":items})))
}

pub(super) fn valid_text_timing(timing: &str, start: i64, end: i64) -> bool {
    match timing {
        "timed" => {
            start >= 0 && end > start && end.saturating_sub(start) <= 120000
        }
        "untimed" => start == 0 && end == 0,
        _ => false,
    }
}
