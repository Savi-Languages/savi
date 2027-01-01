use super::*;

pub(super) async fn settings(
    store: &InMemoryStore,
    user_id: &str,
) -> anyhow::Result<BTreeMap<String, SettingRow>> {
    #[cfg(test)]
    if store
        .fail_next_settings_read
        .swap(false, std::sync::atomic::Ordering::Relaxed)
    {
        anyhow::bail!("Settings unavailable");
    }
    let inner = store.inner.lock().unwrap();
    // Group this user's leaves by top-level key, reassemble each.
    let mut groups: BTreeMap<String, Vec<Leaf>> = BTreeMap::new();
    for ((u, leaf_key), leaf) in inner.settings.iter() {
        if u == user_id {
            groups
                .entry(top_key_of(leaf_key).to_string())
                .or_default()
                .push(leaf.clone());
        }
    }
    Ok(groups
        .into_iter()
        .map(|(k, leaves)| {
            let row = setting_row_from_leaves(&k, &leaves, 0, 0);
            (k, row)
        })
        .collect())
}

pub(super) async fn write_setting(
    store: &InMemoryStore,
    user_id: &str,
    key: &str,
    value: serde_json::Value,
    updated_at_ms: i64,
    expected_version: Option<i64>,
) -> anyhow::Result<Option<SettingRow>> {
    let leaves = flatten(key, &value).map_err(|e| anyhow::anyhow!(e))?;
    let mut inner = store.inner.lock().unwrap();
    // Top-key-level LWW: the whole object replaces atomically iff its clock
    // is >= the newest stored leaf under this key (leaves move in
    // lockstep).
    let prefix = format!("{key}.");
    let existing: Vec<(String, String)> = inner
        .settings
        .keys()
        .filter(|(u, k)| u == user_id && (k == key || k.starts_with(&prefix)))
        .cloned()
        .collect();
    let cur_max_ts = existing
        .iter()
        .map(|k| inner.settings[k].updated_at_ms)
        .max();
    let version = existing
        .iter()
        .map(|k| inner.settings[k].version)
        .max()
        .unwrap_or(0);
    let apply = cur_max_ts.map(|t| updated_at_ms >= t).unwrap_or(true);
    if expected_version.is_some_and(|v| v != version || !apply) {
        return Ok(None);
    }
    let new_version = version + 1;
    if apply {
        for k in &existing {
            inner.settings.remove(k);
        }
        for (leaf_key, val, vtype) in &leaves {
            inner.settings.insert(
                (user_id.to_string(), leaf_key.clone()),
                Leaf {
                    key: leaf_key.clone(),
                    value: val.clone(),
                    value_type: (*vtype).to_string(),
                    version: new_version,
                    updated_at_ms,
                },
            );
        }
    }
    // Reassemble the current (post-write) state under `key` — the winning
    // row.
    let current: Vec<Leaf> = inner
        .settings
        .iter()
        .filter(|((u, k), _)| {
            u == user_id && (k == key || k.starts_with(&prefix))
        })
        .map(|(_, leaf)| leaf.clone())
        .collect();
    Ok(Some(setting_row_from_leaves(
        key,
        &current,
        new_version,
        updated_at_ms,
    )))
}

pub(super) async fn recall(
    store: &InMemoryStore,
    user: &str,
    key: &str,
    slot: i16,
    record: Option<&str>,
) -> anyhow::Result<Vec<String>> {
    let mut inner = store.inner.lock().unwrap();
    if let Some(value) = record {
        inner
            .recall
            .entry((user.into(), key.into(), slot))
            .or_insert_with(|| value.into());
    }
    Ok((0..=10)
        .filter_map(|i| {
            inner.recall.get(&(user.into(), key.into(), i)).cloned()
        })
        .collect())
}

pub(super) async fn playback_position(
    store: &InMemoryStore,
    user_id: &str,
    episode_key: &str,
) -> anyhow::Result<Option<PlaybackPositionRow>> {
    let inner = store.inner.lock().unwrap();
    Ok(inner
        .playback_positions
        .get(&(user_id.to_string(), episode_key.to_string()))
        .cloned())
}

pub(super) async fn put_playback_position(
    store: &InMemoryStore,
    user_id: &str,
    episode_key: &str,
    row: PlaybackPositionRow,
) -> anyhow::Result<PlaybackPositionRow> {
    let mut inner = store.inner.lock().unwrap();
    let k = (user_id.to_string(), episode_key.to_string());
    match inner.playback_positions.get(&k) {
        Some(cur) if row.updated_at_ms < cur.updated_at_ms => Ok(cur.clone()),
        _ => {
            inner.playback_positions.insert(k, row.clone());
            Ok(row)
        }
    }
}

pub(super) async fn drive_token_get(
    store: &InMemoryStore,
    user_id: &str,
) -> anyhow::Result<Option<DriveTokenRow>> {
    Ok(store
        .inner
        .lock()
        .unwrap()
        .drive_tokens
        .get(user_id)
        .cloned())
}

pub(super) async fn drive_token_put(
    store: &InMemoryStore,
    user_id: &str,
    refresh_token_enc: Vec<u8>,
    google_email: Option<String>,
    scope: &str,
    now_ms: i64,
) -> anyhow::Result<()> {
    let mut inner = store.inner.lock().unwrap();
    let created_at_ms = inner
        .drive_tokens
        .get(user_id)
        .map(|r| r.created_at_ms)
        .unwrap_or(now_ms);
    inner.drive_tokens.insert(
        user_id.to_string(),
        DriveTokenRow {
            refresh_token_enc,
            google_email,
            confirmed: false,
            scope: scope.to_string(),
            created_at_ms,
            updated_at_ms: now_ms,
        },
    );
    Ok(())
}

pub(super) async fn drive_token_confirm(
    store: &InMemoryStore,
    user_id: &str,
) -> anyhow::Result<Option<DriveTokenRow>> {
    let mut inner = store.inner.lock().unwrap();
    Ok(inner.drive_tokens.get_mut(user_id).map(|row| {
        row.confirmed = true;
        row.clone()
    }))
}

pub(super) async fn drive_token_delete(
    store: &InMemoryStore,
    user_id: &str,
) -> anyhow::Result<()> {
    store.inner.lock().unwrap().drive_tokens.remove(user_id);
    Ok(())
}

pub(super) async fn oauth_state_put(
    store: &InMemoryStore,
    state: &str,
    user_id: &str,
    pkce_verifier: &str,
    now_ms: i64,
) -> anyhow::Result<()> {
    let mut inner = store.inner.lock().unwrap();
    inner
        .oauth_states
        .retain(|_, row| now_ms - row.created_at_ms <= OAUTH_STATE_TTL_MS);
    inner.oauth_states.insert(
        state.to_string(),
        OauthStateRow {
            user_id: user_id.to_string(),
            pkce_verifier: pkce_verifier.to_string(),
            created_at_ms: now_ms,
        },
    );
    Ok(())
}

pub(super) async fn oauth_state_take(
    store: &InMemoryStore,
    state: &str,
) -> anyhow::Result<Option<OauthStateRow>> {
    Ok(store.inner.lock().unwrap().oauth_states.remove(state))
}

pub(super) async fn poster_get(
    store: &InMemoryStore,
    show_key: &str,
) -> anyhow::Result<Option<PosterRow>> {
    Ok(store.inner.lock().unwrap().posters.get(show_key).cloned())
}

pub(super) async fn poster_put(
    store: &InMemoryStore,
    row: PosterRow,
) -> anyhow::Result<()> {
    store
        .inner
        .lock()
        .unwrap()
        .posters
        .insert(row.show_key.clone(), row);
    Ok(())
}

pub(super) async fn api_keys(
    store: &InMemoryStore,
    user_id: &str,
    provider: Option<&str>,
) -> anyhow::Result<Vec<ApiKeyRow>> {
    let inner = store.inner.lock().unwrap();
    let mut out: Vec<ApiKeyRow> = inner
        .api_keys
        .iter()
        .filter(|(u, row)| {
            u == user_id && provider.is_none_or(|p| row.provider == p)
        })
        .map(|(_, row)| row.clone())
        .collect();
    // Stable sort: same-instant keys keep insertion order.
    out.sort_by_key(|row| row.created_at_ms);
    Ok(out)
}

pub(super) async fn api_key_put(
    store: &InMemoryStore,
    user_id: &str,
    row: ApiKeyRow,
    caps: KeyCaps,
) -> anyhow::Result<bool> {
    // One lock across count and push, which is what makes it atomic.
    let mut inner = store.inner.lock().unwrap();
    let held = inner.api_keys.iter().filter(|(u, _)| u == user_id);
    let total = held.clone().count();
    let same = held.filter(|(_, r)| r.provider == row.provider).count();
    if same >= caps.per_provider || total >= caps.total {
        return Ok(false);
    }
    inner.api_keys.push((user_id.to_string(), row));
    Ok(true)
}

pub(super) async fn api_key_delete(
    store: &InMemoryStore,
    user_id: &str,
    id: &str,
) -> anyhow::Result<bool> {
    let mut inner = store.inner.lock().unwrap();
    let before = inner.api_keys.len();
    inner
        .api_keys
        .retain(|(u, row)| !(u == user_id && row.id == id));
    Ok(inner.api_keys.len() < before)
}
pub(super) async fn api_key_mark_exhausted(
    store: &InMemoryStore,
    user_id: &str,
    id: &str,
    until_ms: i64,
) -> anyhow::Result<()> {
    let mut inner = store.inner.lock().unwrap();
    for (u, row) in inner.api_keys.iter_mut() {
        if u == user_id && row.id == id {
            row.exhausted_until_ms = until_ms;
        }
    }
    Ok(())
}
