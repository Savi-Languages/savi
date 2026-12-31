use super::*;

pub(super) async fn watch_context_compare_and_set(
    store: &InMemoryStore,
    user: &str,
    key: &str,
    previous: Option<&str>,
    payload: &str,
) -> anyhow::Result<bool> {
    let mut inner = store.inner.lock().unwrap();
    let id = (user.to_owned(), key.to_owned());
    if inner.watch_context.get(&id).map(|v| v.0.as_str()) != previous {
        return Ok(false);
    }
    inner
        .watch_context
        .insert(id, (payload.to_owned(), savi_core::event::now_ms()));
    Ok(true)
}
pub(super) async fn watch_context_get(
    store: &InMemoryStore,
    user: &str,
    key: &str,
) -> anyhow::Result<Option<String>> {
    #[cfg(test)]
    if key.starts_with("anki:")
        && store
            .fail_next_anki_read
            .swap(false, std::sync::atomic::Ordering::Relaxed)
    {
        anyhow::bail!("Anki unavailable");
    }
    Ok(store
        .inner
        .lock()
        .unwrap()
        .watch_context
        .get(&(user.into(), key.into()))
        .map(|v| v.0.clone()))
}
pub(super) async fn watch_context_put(
    store: &InMemoryStore,
    user: &str,
    key: &str,
    payload: &str,
) -> anyhow::Result<()> {
    store.inner.lock().unwrap().watch_context.insert(
        (user.into(), key.into()),
        (payload.into(), savi_core::event::now_ms()),
    );
    Ok(())
}
pub(super) async fn watch_context_existing_keys(
    store: &InMemoryStore,
    user: &str,
    keys: &[String],
) -> anyhow::Result<HashSet<String>> {
    let inner = store.inner.lock().unwrap();
    let owner = user.to_owned();
    Ok(keys
        .iter()
        .filter(|key| {
            inner
                .watch_context
                .contains_key(&(owner.clone(), (*key).clone()))
        })
        .cloned()
        .collect())
}
pub(super) async fn watch_context_recent(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<Vec<String>> {
    let inner = store.inner.lock().unwrap();
    let mut rows: Vec<_> = inner
        .watch_context
        .iter()
        .filter(|((u, k), _)| u == user && k.starts_with("decision:"))
        .map(|(_, v)| v.clone())
        .collect();
    rows.sort_by_key(|v| std::cmp::Reverse(v.1));
    Ok(rows.into_iter().take(100).map(|v| v.0).collect())
}
pub(super) async fn watch_review_list(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    store
        .review_snapshot_reads
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    store.watch_review_snapshot(None, user, None)
}
pub(super) async fn saved_review_items(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    store.watch_review_snapshot(
        Some(crate::watch_review::ReviewSelection::Saved),
        user,
        None,
    )
}
pub(super) async fn known_review_items(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    store.watch_review_snapshot(
        Some(crate::watch_review::ReviewSelection::Known),
        user,
        None,
    )
}
pub(super) async fn watch_review_scoped(
    store: &InMemoryStore,
    user: &str,
    scope: crate::watch_review::ReviewScope<'_>,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    store.watch_review_snapshot(None, user, Some(scope))
}
pub(super) async fn watch_review_is_bookmark(
    store: &InMemoryStore,
    user: &str,
    id: &str,
) -> anyhow::Result<bool> {
    let inner = store.inner.lock().unwrap();
    Ok(inner
        .watch_review
        .get(&(user.into(), id.into()))
        .is_some_and(|item| item.kind == "bookmark"))
}
pub(super) async fn watch_review_untimed_candidates(
    store: &InMemoryStore,
    user: &str,
    lang: &str,
    episode: &str,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    let inner = store.inner.lock().unwrap();
    Ok(inner
        .watch_review
        .iter()
        .filter(|((owner, _), item)| {
            owner == user
                && item.text_timing == "untimed"
                && item.lang == lang
                && item.episode_id == episode
        })
        .map(|(_, item)| item.clone())
        .collect())
}
pub(super) async fn watch_review_save(
    store: &InMemoryStore,
    user: &str,
    item: crate::watch_review::WatchItem,
) -> anyhow::Result<crate::watch_review::WatchItem> {
    let mut inner = store.inner.lock().unwrap();
    let mut saved = inner
        .watch_review
        .entry((user.into(), item.id.clone()))
        .or_insert(item)
        .clone();
    crate::watch_review::fold_actions(
        std::slice::from_mut(&mut saved),
        inner
            .watch_actions
            .get(user)
            .map(Vec::as_slice)
            .unwrap_or(&[]),
    );
    Ok(saved)
}
pub(super) async fn watch_review_action_with_history(
    store: &InMemoryStore,
    user: &str,
    action: crate::watch_review::WatchAction,
    daily_limit: usize,
    history: Option<crate::watch_review::HistoryPrompt>,
) -> anyhow::Result<Option<crate::watch_review::WatchItem>> {
    let mut inner = store.inner.lock().unwrap();
    let retired = memory_retired(&inner, user);
    let mut rows: Vec<_> = inner
        .watch_review
        .iter()
        .filter(|((u, _), _)| u == user)
        .map(|(_, v)| v.clone())
        .collect();
    let actions = inner.watch_actions.entry(user.into()).or_default();
    crate::watch_review::fold_actions(&mut rows, actions);
    let Some(index) = rows.iter().position(|i| i.id == action.item_id) else {
        return Ok(None);
    };
    let hidden = retired.contains(
        &crate::review_pipeline::content::item_source_key(&rows[index]),
    );
    let hide = hidden && action.action == "undo_known";
    if crate::watch_review::action_already_applied(
        &rows[index],
        &rows,
        actions,
        &action,
    )
    .map_err(anyhow::Error::msg)?
    {
        if hide {
            crate::watch_review::hide_retired_source(&mut rows[index]);
        }
        return Ok(Some(rows[index].clone()));
    }
    anyhow::ensure!(
        !hidden
            || matches!(
                action.action.as_str(),
                "dismiss" | "already_known" | "undo_known" | "remove_bookmark"
            ),
        "The source transcript changed; sync reviews before continuing"
    );
    // A retired schedule is not active practice. Keep its receipts in
    // this snapshot for the daily limit and preserve any Known decision.
    if action.action == "admit" && !retired.is_empty() {
        for other in &mut rows {
            if other.id != action.item_id
                && other.state == "scheduled"
                && retired.contains(
                    &crate::review_pipeline::content::item_source_key(other),
                )
            {
                other.dismissed = true;
            }
        }
    }
    crate::watch_review::check_admission(&rows, actions, &action, daily_limit)
        .map_err(anyhow::Error::msg)?;
    crate::watch_review::apply_action(&mut rows[index], &action)
        .map_err(anyhow::Error::msg)?;
    let record = crate::watch_review::records_knowledge(&rows[index], &action);
    let learning = action.action == "learn";
    let undo = action.action == "undo_known";
    let word_action = crate::watch_review::word_action(&rows[index], &action);
    let check = history.and_then(|p| p.accepted(&rows[index], &action));
    actions.push(action);
    if let Some(check) = check {
        let item = &rows[index];
        let key = (user.into(), item.lang.clone(), item.focus.trim().into());
        if inner
            .history_clears
            .get(&key)
            .is_none_or(|at| check.at > *at)
        {
            inner.history_checks.entry(key).or_default().push(check);
        }
    }
    if let Some(event) = word_action {
        if inner.seen.insert(event.id.clone()) {
            inner.seq += 1;
            let seq = inner.seq;
            inner.actions.push((user.into(), seq, event));
        }
    }
    if record {
        let mut k = crate::review_pipeline::confirmed_item(&rows[index]);
        if learning {
            k.source = "learning".into();
        }
        if undo {
            k.source = "undone".into();
        }
        *inner.review_revisions.entry(user.into()).or_default() += 1;
        inner
            .review_knowledge
            .insert((user.into(), k.id.clone()), k);
    }
    if hide {
        crate::watch_review::hide_retired_source(&mut rows[index]);
    }
    Ok(Some(rows[index].clone()))
}
