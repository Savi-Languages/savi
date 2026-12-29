use super::{
    screenshot_key, valid_screenshot, valid_text_timing, vocabulary, ApiError,
    ApiResult, AppState, Arc, AuthUser, Digest, Json, ReviewScope, SaveItem,
    Sha256, State, StatusCode, WatchAction, WatchItem,
};

pub async fn save(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(b): Json<SaveItem>,
) -> ApiResult<Json<serde_json::Value>> {
    // Finish and persist the assessment even if a browser timeout drops its
    // response future. A retry can then observe the completed decision.
    tokio::spawn(async move { save_inner(s, user, b).await })
        .await
        .map_err(|_| ApiError::internal("Review assessment worker failed"))?
}

pub(crate) fn capture_decision_keys(
    lang: &str,
    episode: &str,
    start_ms: i64,
    text: &str,
) -> [String; 2] {
    [
        format!("decision:{}", timed_id(lang, episode, start_ms, "")),
        format!("decision:{}", untimed_id(lang, episode, text, "")),
    ]
}

fn timed_id(lang: &str, episode: &str, at: i64, focus: &str) -> String {
    let key = serde_json::to_vec(&(lang, episode, at, focus)).unwrap();
    format!("{:x}", Sha256::digest(key))
}

fn untimed_id(lang: &str, episode: &str, text: &str, focus: &str) -> String {
    let key = serde_json::to_vec(&(
        "untimed",
        lang,
        episode,
        text.trim(),
        focus.trim(),
    ))
    .unwrap();
    format!("{:x}", Sha256::digest(key))
}

// Direct saves and selections from any parent represent the same untimed
// target. Older selections were keyed by parent ID. Reuse their stored ID
// so ratings and the existing immutable action history remain attached.
pub(super) fn untimed_target_id(
    existing: &[WatchItem],
    kind: &str,
    lang: &str,
    episode: &str,
    text: &str,
    focus: &str,
) -> String {
    let text = text.trim();
    let focus = focus.trim();
    let canonical = untimed_id(lang, episode, text, focus);
    // Keep the assessment cache key stable. A hover's final focus can
    // differ from its input, so explicit targets use a separate namespace.
    if kind == "hover" {
        return canonical;
    }
    let bookmark = kind == "bookmark";
    existing
        .iter()
        .filter(|item| {
            let compatible = if bookmark {
                item.kind == "bookmark"
            } else {
                matches!(item.kind.as_str(), "learn" | "refresh")
            };
            compatible
                && item.text_timing == "untimed"
                && item.lang == lang
                && item.episode_id == episode
                && item.line_text.trim() == text
                && item.focus.trim() == focus
        })
        .min_by_key(|item| (item.id != canonical, item.created_at_ms, &item.id))
        .map(|item| item.id.clone())
        .unwrap_or_else(|| {
            let role = if bookmark { "bookmark" } else { "target" };
            let key =
                serde_json::to_vec(&("untimed", role, &canonical)).unwrap();
            format!("{:x}", Sha256::digest(key))
        })
}

// Legacy timed bookmarks retain their IDs. A new bookmark or a learning
// item colliding with a legacy bookmark uses its own namespace.
pub(super) async fn timed_review_ids(
    store: &dyn crate::store::Store,
    user: &str,
    lang: &str,
    episode: &str,
    at: i64,
    focus: &str,
    kind: &str,
) -> ApiResult<(String, String)> {
    let legacy = timed_id(lang, episode, at, focus);
    let legacy_is_bookmark =
        store.watch_review_is_bookmark(user, &legacy).await?;
    if (kind == "bookmark") == legacy_is_bookmark {
        return Ok((legacy.clone(), legacy));
    }
    let namespace = match kind {
        "bookmark" | "hover" => kind,
        _ => "learn",
    };
    let key =
        serde_json::to_vec(&(lang, episode, at, namespace, focus)).unwrap();
    Ok((format!("{:x}", Sha256::digest(key)), legacy))
}

async fn save_inner(
    s: Arc<AppState>,
    user: String,
    mut b: SaveItem,
) -> ApiResult<Json<serde_json::Value>> {
    if b.lang.is_empty()
        || b.lang.len() > 20
        || b.episode_id.is_empty()
        || b.episode_id.len() > 256
        || b.line_text.trim().is_empty()
        || b.line_text.len() > 16000
        || b.context.len() > 4
        || b.context.iter().any(|l| l.len() > 4000)
        || b.focus.len() > 512
        || b.meaning.len() > 8000
        || b.reason.len() > 2000
        || b.show.len() > 512
        || b.episode_title.len() > 512
        || b.line_start_ms < 0
        || !valid_text_timing(&b.text_timing, b.line_start_ms, b.line_end_ms)
        || !matches!(
            b.kind.as_str(),
            "learn" | "refresh" | "hover" | "bookmark"
        )
        || (b.kind == "hover" && b.dwell_ms < 1500)
    {
        return Err(ApiError::bad_request(
            "Invalid review line or hover shorter than 1.5 seconds",
        ));
    }
    if b.kind == "hover"
        && !s
            .store
            .settings(&user)
            .await?
            .get("saviSavePausedHovers")
            .is_some_and(|r| r.value == true)
    {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "Paused-hover saving is disabled",
        ));
    }
    if b.text_timing == "untimed" && b.screenshot_data_url.is_some() {
        return Err(ApiError::bad_request(
            "Untimed text cannot attach a timed scene screenshot",
        ));
    }
    if b.kind == "hover" && b.lang == "ja" {
        if let Some(image) = &b.screenshot_data_url {
            if !valid_screenshot(image) {
                return Err(ApiError::bad_request(
                    "Invalid or oversized screenshot",
                ));
            }
            s.store
                .watch_context_put(
                    &user,
                    &screenshot_key(&b.lang, &b.episode_id, b.line_start_ms),
                    image,
                )
                .await?;
        }
        if crate::review_pipeline::enabled(&s, &user).await? {
            return crate::review_pipeline::interest(s, user, b).await;
        }
        if s.store.review_imported(&user).await? {
            // Pausing the new mode must not silently restore the old Anki
            // selector. The existing client outbox retains this hover until
            // processing resumes.
            return Err(ApiError::new(StatusCode::SERVICE_UNAVAILABLE,
                "Savi vocabulary review is paused; enable background review to \
                     process hovers",
            ));
        }
    }
    if let Some(image) = &b.screenshot_data_url {
        if !valid_screenshot(image) {
            return Err(ApiError::bad_request(
                "Invalid or oversized screenshot",
            ));
        }
    }
    // Explicit study actions should reuse a matching learning target.
    // A separate Save still owns its bookmark and never schedules a card.
    if b.kind == "bookmark"
        && b.bookmarked == Some(false)
        && b.text_timing == "timed"
        && !b.focus.trim().is_empty()
    {
        let existing = s
            .store
            .watch_review_scoped(&user, ReviewScope::Capture(&b))
            .await?
            .into_iter()
            .filter(|item| {
                item.line_text == b.line_text
                    && item.line_end_ms == b.line_end_ms
                    && item.focus == b.focus
                    && item.learning_kind == "vocabulary"
                    && item.kind != "discovery"
            })
            .min_by_key(|item| {
                (
                    item.state != "scheduled",
                    item.created_at_ms,
                    item.id.clone(),
                )
            });
        if let Some(item) = existing {
            return Ok(Json(serde_json::to_value(item).unwrap()));
        }
    }
    let image_key = screenshot_key(&b.lang, &b.episode_id, b.line_start_ms);
    let screenshot = b.screenshot_data_url.take();
    let (id, legacy_id) = if b.text_timing == "untimed" {
        let existing = if b.kind == "hover" {
            Vec::new()
        } else {
            s.store
                .watch_review_untimed_candidates(&user, &b.lang, &b.episode_id)
                .await?
        };
        let id = untimed_target_id(
            &existing,
            &b.kind,
            &b.lang,
            &b.episode_id,
            &b.line_text,
            &b.focus,
        );
        (id.clone(), id)
    } else {
        let focus = if b.kind == "hover" {
            ""
        } else {
            b.focus.trim()
        };
        timed_review_ids(
            s.store.as_ref(),
            &user,
            &b.lang,
            &b.episode_id,
            b.line_start_ms,
            focus,
            &b.kind,
        )
        .await?
    };
    let now = savi_core::event::now_ms();
    let mut assessment = None;
    let _guard;
    if b.kind == "hover" {
        let lock = s
            .target_locks
            .builder_lock(&format!("watch-interest:{user}:{legacy_id}"));
        _guard = lock.lock_owned().await;
        let scope = if b.text_timing == "untimed" {
            // The assessed focus can differ from the input that owns the ID.
            ReviewScope::Id(&id)
        } else {
            ReviewScope::Capture(&b)
        };
        if let Some(existing) = s
            .store
            .watch_review_scoped(&user, scope)
            .await?
            .into_iter()
            .find(|item| item.kind != "bookmark")
        {
            if let Some(image) = &screenshot {
                s.store.watch_context_put(&user, &image_key, image).await?;
            }
            return Ok(Json(serde_json::to_value(existing).unwrap()));
        }
        // Only the item identity changes when a bookmark owns the old ID.
        let audit_key = format!("decision:{legacy_id}");
        if let Some(raw) = s.store.watch_context_get(&user, &audit_key).await? {
            if let Ok(old) =
                serde_json::from_str::<crate::watch_selection::Assessment>(&raw)
            {
                let projections =
                    crate::routes::projections(&s, &user, &b.lang).await?;
                let snapshot_raw = s
                    .store
                    .watch_context_get(&user, &format!("anki:{}", b.lang))
                    .await?;
                let snapshot = snapshot_raw.as_ref().and_then(|value| {
                    serde_json::from_str::<
                        crate::watch_selection::KnowledgeSnapshot,
                    >(value)
                    .ok()
                });
                let snapshot_valid =
                    snapshot_raw.is_none() || snapshot.is_some();
                let baseline =
                    crate::watch_selection::knowledge_baseline(&s, &user)
                        .await?;
                let saved = s
                    .store
                    .watch_review_scoped(&user, ReviewScope::Language(&b.lang))
                    .await?;
                let version = crate::watch_selection::evidence_version(
                    projections.folded_through_seq,
                    projections.folded_rows,
                    snapshot.as_ref(),
                    baseline,
                    &b.lang,
                    &saved,
                );
                let evidence_unchanged =
                    snapshot_valid && version == old.evidence_version;
                if evidence_unchanged
                    && old.status == "skipped"
                    && now - old.checked_at_ms < 86400000
                {
                    return Ok(Json(serde_json::json!({"decision":"skipped",
                            "reason":old.reason})));
                }
                if evidence_unchanged
                    && old.status == "pending"
                    && old.retry_at_ms > now
                {
                    return Err(ApiError::new(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "AI assessment pending; retry later",
                    ));
                }
            }
        }
        let checked =
            crate::watch_selection::assess(&s, &user, &id, &b).await?;
        if checked.status != "saved" {
            s.store
                .watch_context_put(
                    &user,
                    &audit_key,
                    &serde_json::to_string(&checked).unwrap(),
                )
                .await?;
            if checked.status == "skipped" {
                return Ok(Json(serde_json::json!({"decision":"skipped",
                        "reason":checked.reason})));
            }
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                checked.reason,
            ));
        }
        // Recheck consent after a potentially slow model call.
        if !s
            .store
            .settings(&user)
            .await?
            .get("saviSavePausedHovers")
            .is_some_and(|r| r.value == true)
        {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "Paused-hover saving is disabled",
            ));
        }
        let pick = checked.pick.as_ref().unwrap();
        b.focus = pick.focus.clone();
        b.meaning = pick.meaning.clone();
        b.reason = format!("{} {}", pick.reason, pick.novelty)
            .trim()
            .to_string();
        assessment = Some(checked);
    }
    let state = if b.kind == "hover" {
        "candidate"
    } else if b.kind == "bookmark" {
        "bookmark"
    } else {
        "scheduled"
    };
    let item = WatchItem {
        bookmarked: b.bookmarked,
        learning_point: None,
        id,
        lang: b.lang,
        episode_id: b.episode_id,
        show: b.show,
        episode_title: b.episode_title,
        line_start_ms: b.line_start_ms,
        line_end_ms: b.line_end_ms,
        line_text: b.line_text,
        text_timing: b.text_timing,
        focus: b.focus,
        meaning: b.meaning,
        reason: b.reason,
        kind: b.kind,
        created_at_ms: now,
        due_at_ms: if state == "scheduled" {
            now
        } else {
            8_000_000_000_000_000
        },
        dismissed: false,
        state: state.into(),
        context: b.context,
        learning_kind: vocabulary(),
        schedule: None,
        admitted_at_ms: None,
        feedback: None,
    };
    let mut saved = s.store.watch_review_save(&user, item).await?;
    if let Some(image) = screenshot {
        s.store.watch_context_put(&user, &image_key, &image).await?;
    }
    if saved.state == "candidate" && !saved.dismissed {
        let settings = s.store.settings(&user).await?;
        if settings
            .get("saviAutoAdmit")
            .is_some_and(|r| r.value == true)
        {
            let limit = settings
                .get("saviDailyAdmissions")
                .and_then(|r| r.value.as_u64())
                .unwrap_or(3)
                .min(20) as usize;
            // A full queue is not a failed save: preserve the candidate.
            if let Ok(Some(admitted)) = s
                .store
                .watch_review_action(
                    &user,
                    WatchAction {
                        id: uuid::Uuid::new_v4(),
                        item_id: saved.id.clone(),
                        action: "admit".into(),
                        at_ms: now,
                    },
                    limit,
                )
                .await
            {
                saved = admitted;
            }
        }
    }
    if let Some(checked) = assessment {
        s.store
            .watch_context_put(
                &user,
                &format!("decision:{legacy_id}"),
                &serde_json::to_string(&checked).unwrap(),
            )
            .await?;
    }
    Ok(Json(serde_json::to_value(saved).unwrap()))
}
