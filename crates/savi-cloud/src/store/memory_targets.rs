use super::*;

pub(super) async fn target_profile_get(
    store: &InMemoryStore,
    key: &str,
) -> anyhow::Result<Option<String>> {
    Ok(store
        .inner
        .lock()
        .unwrap()
        .target_profiles
        .get(key)
        .cloned())
}
pub(super) async fn target_profile_put(
    store: &InMemoryStore,
    key: &str,
    payload: &str,
) -> anyhow::Result<()> {
    store
        .inner
        .lock()
        .unwrap()
        .target_profiles
        .insert(key.into(), payload.into());
    Ok(())
}
pub(super) async fn target_season_profiles(
    store: &InMemoryStore,
    prefix: &str,
) -> anyhow::Result<Vec<(String, String)>> {
    Ok(store
        .inner
        .lock()
        .unwrap()
        .target_profiles
        .iter()
        .filter(|(key, _)| key.starts_with(prefix))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect())
}
pub(super) async fn target_feedback(
    store: &InMemoryStore,
    user: &str,
    lang: &str,
    tmdb: i64,
) -> anyhow::Result<Vec<LearningAction>> {
    let prefix = format!("episode:{tmdb}:S");
    let base = crate::routes::base_lang(lang);
    let mut actions: Vec<_> = store
        .inner
        .lock()
        .unwrap()
        .actions
        .iter()
        .filter(|(u, _, a)| {
            u == user
                && crate::routes::base_lang(&a.lang) == base
                && a.source.as_deref().is_some_and(|s| s.starts_with(&prefix))
                && a.kind == ActionKind::TargetDismissedNotThis
        })
        .map(|(_, _, a)| a.clone())
        .collect();
    actions.sort_by(|a, b| {
        (a.occurred_at_ms, &a.id).cmp(&(b.occurred_at_ms, &b.id))
    });
    Ok(actions)
}
pub(super) async fn target_pick_get(
    store: &InMemoryStore,
    user: &str,
    key: &str,
) -> anyhow::Result<Option<String>> {
    Ok(store
        .inner
        .lock()
        .unwrap()
        .target_picks
        .get(&(user.into(), key.into()))
        .cloned())
}
pub(super) async fn target_pick_put(
    store: &InMemoryStore,
    user: &str,
    key: &str,
    payload: &str,
) -> anyhow::Result<()> {
    store
        .inner
        .lock()
        .unwrap()
        .target_picks
        .insert((user.into(), key.into()), payload.into());
    Ok(())
}
