use super::{
    now_ms, ApiResult, AppState, Arc, AuthUser, Json, ReviewScope, State, Value,
};
use serde_json::json;

pub(super) fn is_enabled(
    settings: &std::collections::BTreeMap<String, crate::store::SettingRow>,
) -> bool {
    !settings
        .get("saviBackgroundReview")
        .is_some_and(|s| s.value == true)
        && !settings
            .get("saviVocabularyBootstrapped")
            .is_some_and(|s| s.value == true)
        && settings
            .get("saviEpisodeDiscoveries")
            .is_some_and(|s| s.value == true)
}

pub async fn status(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Value>> {
    let items = s
        .store
        .watch_review_scoped(&user, ReviewScope::Discoveries)
        .await?;
    let start = now_ms().div_euclid(86400000) * 86400000;
    let used = items
        .iter()
        .filter(|i| {
            i.kind == "discovery"
                && i.admitted_at_ms
                    .is_some_and(|t| t >= start && t < start + 86400000)
        })
        .count();
    Ok(Json(
        json!({"enabled":is_enabled(&s.store.settings(&user).await?),
            "used":used,
            "limit":10,
            "remaining":10usize.saturating_sub(used),
            "resetsAtMs":start+86400000}),
    ))
}
