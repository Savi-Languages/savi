use super::*;

pub(in crate::store) async fn watch_context_compare_and_set(
    store: &PgStore,
    user: &str,
    key: &str,
    previous: Option<&str>,
    payload: &str,
) -> anyhow::Result<bool> {
    let now = savi_core::event::now_ms();
    let query = match previous {
        Some(old) => sqlx::query(
            "UPDATE watch_review_context SET payload=$3, \
             updated_at_ms=$4 WHERE user_id=$1 AND key=$2 \
             AND payload=$5",
        )
        .bind(user)
        .bind(key)
        .bind(payload)
        .bind(now)
        .bind(old),
        None => sqlx::query(
            "INSERT INTO watch_review_context \
             (user_id,key,payload,updated_at_ms) VALUES ($1,$2,$3,$4) \
             ON CONFLICT(user_id,key) DO NOTHING",
        )
        .bind(user)
        .bind(key)
        .bind(payload)
        .bind(now),
    };
    Ok(query.execute(&store.pool).await?.rows_affected() == 1)
}
pub(in crate::store) async fn watch_context_get(
    store: &PgStore,
    user: &str,
    key: &str,
) -> anyhow::Result<Option<String>> {
    let started = std::time::Instant::now();
    let value: Option<String> = sqlx::query_scalar(
        "SELECT payload FROM watch_review_context WHERE user_id=$1 AND \
             key=$2",
    )
    .bind(user)
    .bind(key)
    .persistent(false)
    .fetch_optional(&store.pool)
    .await?;
    crate::savi_info!(
        "db_read family=watch_context rows={} \
         payload_bytes={} elapsed_ms={}",
        usize::from(value.is_some()),
        value.as_ref().map_or(0, |v| v.len()),
        started.elapsed().as_millis()
    );
    Ok(value)
}
pub(in crate::store) async fn watch_context_put(
    store: &PgStore,
    user: &str,
    key: &str,
    payload: &str,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO \
         watch_review_context(user_id,key,payload,updated_at_ms) \
         VALUES($1,$2,$3,$4) ON CONFLICT(user_id,key) DO UPDATE SET \
         payload=EXCLUDED.payload,updated_at_ms=EXCLUDED.updated_at_ms",
    )
    .bind(user)
    .bind(key)
    .bind(payload)
    .bind(savi_core::event::now_ms())
    .execute(&store.pool)
    .await?;
    Ok(())
}
pub(in crate::store) async fn watch_context_existing_keys(
    store: &PgStore,
    user: &str,
    keys: &[String],
) -> anyhow::Result<HashSet<String>> {
    let keys: Vec<String> = sqlx::query_scalar(
        "SELECT key FROM watch_review_context \
         WHERE user_id=$1 AND key=ANY($2)",
    )
    .bind(user)
    .bind(keys)
    .fetch_all(&store.pool)
    .await?;
    Ok(keys.into_iter().collect())
}
pub(in crate::store) async fn watch_context_recent(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<Vec<String>> {
    Ok(sqlx::query_scalar(
        "SELECT payload FROM watch_review_context \
         WHERE user_id=$1 AND key LIKE 'decision:%' ORDER BY \
         updated_at_ms DESC LIMIT 100",
    )
    .bind(user)
    .fetch_all(&store.pool)
    .await?)
}
pub(in crate::store) async fn watch_review_browse(
    store: &PgStore,
    user: &str,
    query: &crate::watch_shelf::BrowseQuery,
    now: i64,
) -> anyhow::Result<crate::watch_shelf::Page> {
    shelf::browse(store, user, query, now).await
}
async fn review_rows(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    let rows = sqlx::query(
        "SELECT payload,due_at_ms,dismissed FROM \
         watch_review WHERE user_id=$1 ORDER BY due_at_ms",
    )
    .bind(user)
    .fetch_all(&store.pool)
    .await?;
    let mut items: Vec<crate::watch_review::WatchItem> = rows
        .iter()
        .map(|r| -> anyhow::Result<_> {
            let mut item = serde_json::from_str::<
                crate::watch_review::WatchItem,
            >(r.get::<&str, _>("payload"))?;
            item.due_at_ms = r.get("due_at_ms");
            item.dismissed = r.get("dismissed");
            Ok(item)
        })
        .collect::<anyhow::Result<_>>()?;
    let raw: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM \
         watch_review_actions WHERE user_id=$1 ORDER BY seq",
    )
    .bind(user)
    .fetch_all(&store.pool)
    .await?;
    let actions = raw
        .iter()
        .map(|r| serde_json::from_str(r))
        .collect::<Result<Vec<_>, _>>()?;
    crate::watch_review::fold_actions(&mut items, &actions);
    Ok(items)
}

pub(in crate::store) async fn saved_review_items(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    selected_items(store, user, crate::watch_review::ReviewSelection::Saved)
        .await
}

pub(in crate::store) async fn known_review_items(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    selected_items(store, user, crate::watch_review::ReviewSelection::Known)
        .await
}

async fn selected_items(
    store: &PgStore,
    user: &str,
    select: crate::watch_review::ReviewSelection,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    let mut items = review_rows(store, user).await?;
    let retired =
        retired_ids(&mut *store.pool.acquire().await?, user, None).await?;
    items.retain_mut(|item| {
        let hidden = retired.contains(&item.id);
        select.includes(item, hidden)
    });
    Ok(items)
}

pub(in crate::store) async fn watch_review_list(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    let mut items = review_rows(store, user).await?;
    let forms = items
        .iter()
        .filter_map(|i| i.learning_point.as_ref())
        .flat_map(|p| p.forms.clone())
        .collect::<Vec<_>>();
    let known = store.review_knowledge(user, &forms).await?;
    let retired =
        retired_ids(&mut *store.pool.acquire().await?, user, None).await?;
    items.retain(|item| !retired.contains(&item.id));
    crate::review_pipeline::filter_known(&mut items, &known);
    Ok(items)
}
pub(in crate::store) async fn watch_review_scoped(
    store: &PgStore,
    user: &str,
    scope: crate::watch_review::ReviewScope<'_>,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    let (id, fields) = scope.prefilter();
    let stats_lang = match scope {
        crate::watch_review::ReviewScope::PersonalStats(lang) => Some(lang),
        _ => None,
    };
    let rows = sqlx::query(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/watch_review_scoped.sql"
    )))
    .bind(user)
    .bind(id)
    .bind(r"\u0000")
    .bind(fields)
    .bind(stats_lang)
    .persistent(false)
    .fetch_all(&store.pool)
    .await?;
    let mut items = Vec::new();
    for row in rows {
        let mut item: crate::watch_review::WatchItem =
            serde_json::from_str(row.get("payload"))?;
        if !scope.matches(&item) {
            continue;
        }
        item.due_at_ms = row.get("due_at_ms");
        item.dismissed = row.get("dismissed");
        let raw: Vec<String> = row.get("actions");
        let actions = raw
            .iter()
            .map(|r| serde_json::from_str(r))
            .collect::<Result<Vec<_>, _>>()?;
        crate::watch_review::fold_actions(
            std::slice::from_mut(&mut item),
            &actions,
        );
        items.push(item);
    }
    if items.is_empty() {
        return Ok(items);
    }
    let ids: Vec<_> = items.iter().map(|i| i.id.clone()).collect();
    let retired =
        retired_ids(&mut *store.pool.acquire().await?, user, Some(&ids))
            .await?;
    items.retain(|item| !retired.contains(&item.id));
    if stats_lang.is_some() {
        return Ok(items);
    }
    let forms: Vec<_> = items
        .iter()
        .filter_map(|i| i.learning_point.as_ref())
        .flat_map(|p| p.forms.clone())
        .collect();
    let known = if forms.is_empty() {
        Vec::new()
    } else {
        store.review_knowledge(user, &forms).await?
    };
    crate::review_pipeline::filter_known(&mut items, &known);
    items.sort_by(|a, b| {
        a.due_at_ms.cmp(&b.due_at_ms).then_with(|| a.id.cmp(&b.id))
    });
    Ok(items)
}
pub(in crate::store) async fn watch_review_is_bookmark(
    store: &PgStore,
    user: &str,
    id: &str,
) -> anyhow::Result<bool> {
    let exists = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM watch_review WHERE user_id=$1 \
         AND id=$2 AND payload::jsonb->>'kind'='bookmark')",
    )
    .bind(user)
    .bind(id)
    .persistent(false)
    .fetch_one(&store.pool)
    .await?;
    Ok(exists)
}
pub(in crate::store) async fn watch_review_untimed_candidates(
    store: &PgStore,
    user: &str,
    lang: &str,
    episode: &str,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    // NUL can round-trip in the original JSON text but not in jsonb.
    // Leave those rows for Rust's exact identity check.
    let identity =
        (!lang.contains('\0') && !episode.contains('\0')).then(|| {
            serde_json::json!({
                "textTiming": "untimed",
                "lang": lang,
                "episodeId": episode,
            })
            .to_string()
        });
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM watch_review WHERE user_id=$1 AND \
         CASE WHEN strpos(payload, $2) > 0 THEN TRUE \
         ELSE payload::jsonb @> $3::text::jsonb END",
    )
    .bind(user)
    .bind(r"\u0000")
    .bind(identity)
    .persistent(false)
    .fetch_all(&store.pool)
    .await?;
    rows.iter()
        .map(|row| Ok(serde_json::from_str(row)?))
        .collect()
}
pub(in crate::store) async fn watch_review_save(
    store: &PgStore,
    user: &str,
    item: crate::watch_review::WatchItem,
) -> anyhow::Result<crate::watch_review::WatchItem> {
    sqlx::query(
        "INSERT INTO \
         watch_review(user_id,id,payload,due_at_ms,dismissed,shelf) \
         VALUES($1,$2,$3,$4,false,$5::text::jsonb) \
         ON CONFLICT(user_id,id) DO NOTHING",
    )
    .bind(user)
    .bind(&item.id)
    .bind(serde_json::to_string(&item)?)
    .bind(item.due_at_ms)
    .bind(crate::watch_shelf::projection(&item).to_string())
    .execute(&store.pool)
    .await?;
    // Conflicts retain the original payload. Replay only this
    // item's actions, in the same order as watch_review_list.
    let row = sqlx::query(
        "SELECT payload,due_at_ms,dismissed FROM \
         watch_review WHERE user_id=$1 AND id=$2",
    )
    .bind(user)
    .bind(&item.id)
    .fetch_one(&store.pool)
    .await?;
    let mut saved: crate::watch_review::WatchItem =
        serde_json::from_str(row.get::<&str, _>("payload"))?;
    saved.due_at_ms = row.get("due_at_ms");
    saved.dismissed = row.get("dismissed");
    let raw: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM watch_review_actions \
         WHERE user_id=$1 AND item_id=$2 ORDER BY seq",
    )
    .bind(user)
    .bind(&item.id)
    .fetch_all(&store.pool)
    .await?;
    let actions = raw
        .iter()
        .map(|r| serde_json::from_str(r))
        .collect::<Result<Vec<_>, _>>()?;
    crate::watch_review::fold_actions(
        std::slice::from_mut(&mut saved),
        &actions,
    );
    Ok(saved)
}
