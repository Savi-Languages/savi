use super::*;

pub(in crate::store) async fn settings(
    store: &PgStore,
    user_id: &str,
) -> anyhow::Result<std::collections::BTreeMap<String, SettingRow>> {
    store.deallocate_all().await?;
    let rows = sqlx::query(
        "SELECT key, value, value_type, version, updated_at_ms
         FROM settings WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_all(&store.pool)
    .await?;
    // Group leaves by top-level key, reassemble each into its value.
    let mut groups: std::collections::BTreeMap<String, Vec<Leaf>> =
        std::collections::BTreeMap::new();
    for row in &rows {
        let leaf = row_to_leaf(row);
        groups
            .entry(top_key_of(&leaf.key).to_string())
            .or_default()
            .push(leaf);
    }
    Ok(groups
        .into_iter()
        .map(|(k, leaves)| {
            let row = setting_row_from_leaves(&k, &leaves, 0, 0);
            (k, row)
        })
        .collect())
}

pub(in crate::store) async fn write_setting(
    store: &PgStore,
    user_id: &str,
    key: &str,
    value: serde_json::Value,
    updated_at_ms: i64,
    expected_version: Option<i64>,
) -> anyhow::Result<Option<SettingRow>> {
    store.deallocate_all().await?;
    let leaves = flatten(key, &value).map_err(|e| anyhow::anyhow!(e))?;
    let mut tx = store.pool.begin().await?;
    // There is no row to lock on the first save. Serialize all writers of
    // the same account and top-level setting before reading its revision.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("settings:{user_id}:{}", top_key_of(key)))
        .execute(&mut *tx)
        .await?;
    // Top-key-level LWW: the object's leaves are written atomically, so
    // the whole write applies iff its clock is >= the newest stored
    // leaf.
    let meta = sqlx::query(
        "SELECT COALESCE(MAX(updated_at_ms), 0) AS max_ts,
                COALESCE(MAX(version), 0) AS max_ver,
                COUNT(*) AS n
         FROM settings WHERE user_id = $1 AND (key = $2 OR \
          starts_with(key, $2 || '.'))",
    )
    .bind(user_id)
    .bind(key)
    .fetch_one(&mut *tx)
    .await?;
    let max_ts: i64 = meta.get("max_ts");
    let max_ver: i64 = meta.get("max_ver");
    let n: i64 = meta.get("n");
    let apply = n == 0 || updated_at_ms >= max_ts;
    if expected_version.is_some_and(|v| v != max_ver || !apply) {
        tx.rollback().await?;
        return Ok(None);
    }
    let new_version = max_ver + 1;
    if apply {
        sqlx::query(
            "DELETE FROM settings WHERE user_id = $1 AND (key = $2 OR \
                 starts_with(key, $2 || '.'))",
        )
        .bind(user_id)
        .bind(key)
        .execute(&mut *tx)
        .await?;
        for (leaf_key, val, vtype) in &leaves {
            sqlx::query(
                "INSERT INTO settings (user_id, key, value, \
                 value_type, version, updated_at_ms)
                 VALUES ($1, $2, $3, $4, $5, $6)",
            )
            .bind(user_id)
            .bind(leaf_key)
            .bind(val)
            .bind(*vtype)
            .bind(new_version)
            .bind(updated_at_ms)
            .execute(&mut *tx)
            .await?;
        }
    }
    // Read back the winning state under `key` and reassemble it.
    let rows = sqlx::query(
        "SELECT key, value, value_type, version, updated_at_ms FROM \
         settings
         WHERE user_id = $1 AND (key = $2 OR starts_with(key, $2 || \
          '.'))",
    )
    .bind(user_id)
    .bind(key)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let current: Vec<Leaf> = rows.iter().map(row_to_leaf).collect();
    Ok(Some(setting_row_from_leaves(
        key,
        &current,
        new_version,
        updated_at_ms,
    )))
}

pub(in crate::store) async fn recall(
    store: &PgStore,
    user: &str,
    key: &str,
    slot: i16,
    record: Option<&str>,
) -> anyhow::Result<Vec<String>> {
    store.deallocate_all().await?;
    if let Some(value) = record {
        sqlx::query(
            "INSERT INTO episode_recall
            (user_id,version_key,slot,record) VALUES ($1,$2,$3,$4)
            ON CONFLICT DO NOTHING",
        )
        .bind(user)
        .bind(key)
        .bind(slot)
        .bind(value)
        .execute(&store.pool)
        .await?;
    }
    Ok(sqlx::query_scalar::<_, String>(
        "SELECT record FROM episode_recall WHERE user_id = $1
         AND version_key = $2 ORDER BY slot",
    )
    .bind(user)
    .bind(key)
    .fetch_all(&store.pool)
    .await?)
}

pub(in crate::store) async fn playback_position(
    store: &PgStore,
    user_id: &str,
    episode_key: &str,
) -> anyhow::Result<Option<PlaybackPositionRow>> {
    store.deallocate_all().await?;
    let row = sqlx::query(
        "SELECT position_ms, duration_ms, updated_at_ms
         FROM playback_positions WHERE user_id = $1 AND episode_key = \
          $2",
    )
    .bind(user_id)
    .bind(episode_key)
    .fetch_optional(&store.pool)
    .await?;
    Ok(row.as_ref().map(playback_position_row))
}

pub(in crate::store) async fn put_playback_position(
    store: &PgStore,
    user_id: &str,
    episode_key: &str,
    row: PlaybackPositionRow,
) -> anyhow::Result<PlaybackPositionRow> {
    store.deallocate_all().await?;
    // One statement: the WHERE on the conflict branch IS the LWW rule,
    // so two devices racing can't interleave a read and a write.
    sqlx::query(
        "INSERT INTO playback_positions
             (user_id, episode_key, position_ms, duration_ms, \
              updated_at_ms)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, episode_key) DO UPDATE SET
             position_ms = EXCLUDED.position_ms,
             duration_ms = EXCLUDED.duration_ms,
             updated_at_ms = EXCLUDED.updated_at_ms
         WHERE playback_positions.updated_at_ms <= \
          EXCLUDED.updated_at_ms",
    )
    .bind(user_id)
    .bind(episode_key)
    .bind(row.position_ms)
    .bind(row.duration_ms)
    .bind(row.updated_at_ms)
    .execute(&store.pool)
    .await?;
    let winner = sqlx::query(
        "SELECT position_ms, duration_ms, updated_at_ms
         FROM playback_positions WHERE user_id = $1 AND episode_key = \
          $2",
    )
    .bind(user_id)
    .bind(episode_key)
    .fetch_one(&store.pool)
    .await?;
    Ok(playback_position_row(&winner))
}
