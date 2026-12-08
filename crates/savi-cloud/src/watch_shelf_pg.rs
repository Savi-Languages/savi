use super::PgStore;
use crate::watch_review::{apply_action, WatchAction, WatchItem};
use crate::watch_shelf::{
    projection, sort_key, BrowseQuery, Cursor, Episode, Page,
};
use sqlx::{Postgres, Row, Transaction};
use std::collections::HashMap;

// Read the capture and its own actions in one statement so a concurrent
// rating cannot leave an inconsistent bookmark response. Legacy captures
// start with their authoritative due time and visibility columns.
pub(super) async fn item(
    connection: &mut sqlx::PgConnection,
    user: &str,
    id: &str,
) -> anyhow::Result<Option<WatchItem>> {
    let row = sqlx::query(
        "SELECT w.payload,w.due_at_ms,w.dismissed,ARRAY(
           SELECT a.payload FROM watch_review_actions a
           WHERE a.user_id=w.user_id AND a.item_id=w.id ORDER BY a.seq
         ) AS actions FROM watch_review w WHERE w.user_id=$1 AND w.id=$2",
    )
    .bind(user)
    .bind(id)
    .fetch_optional(connection)
    .await?;
    row.map(fold_item).transpose()
}

pub(super) async fn at_source(
    store: &PgStore,
    user: &str,
    cue: &crate::watch_review::SaveItem,
) -> anyhow::Result<Option<WatchItem>> {
    let row = sqlx::query(include_str!("watch_source_cue.sql"))
        .bind(user)
        .bind(&cue.lang)
        .bind(&cue.episode_id)
        .bind(cue.line_start_ms)
        .bind(&cue.text_timing)
        .bind(cue.line_text.trim())
        .fetch_optional(&store.pool)
        .await?;
    row.map(fold_item).transpose()
}

fn fold_item(row: sqlx::postgres::PgRow) -> anyhow::Result<WatchItem> {
    let mut item: WatchItem = serde_json::from_str(row.get("payload"))?;
    item.due_at_ms = row.get("due_at_ms");
    item.dismissed = row.get("dismissed");
    for raw in row.get::<Vec<String>, _>("actions") {
        let action = serde_json::from_str(&raw)?;
        let _ = apply_action(&mut item, &action);
    }
    Ok(item)
}

pub(super) async fn discovery_assessments(
    store: &PgStore,
    user: &str,
    lang: &str,
    episode: &str,
    keys: &[String],
) -> anyhow::Result<crate::watch_discovery::AssessedCues> {
    let mut result = crate::watch_discovery::AssessedCues::default();
    let rows = sqlx::query(include_str!("watch_discovery_assessments.sql"))
        .bind(user)
        .bind(keys)
        .bind(lang)
        .bind(episode)
        .fetch_all(&store.pool)
        .await?;
    for row in rows {
        if let Some(text) = row.get::<Option<String>, _>("line_text") {
            result.untimed.insert(crate::watch_discovery::norm(&text));
        } else {
            result.keys.insert(row.get("key"));
        }
    }
    Ok(result)
}

pub(super) async fn discovery_focuses(
    store: &PgStore,
    user: &str,
    lang: &str,
    keys: Option<&[String]>,
) -> anyhow::Result<Vec<String>> {
    let mut focuses: Vec<String> =
        sqlx::query_scalar(include_str!("watch_discovery_focuses.sql"))
            .bind(user)
            .bind(lang)
            .bind(keys)
            .fetch_all(&store.pool)
            .await?;
    if let Some(keys) = keys {
        focuses.retain(|f| keys.contains(&crate::watch_discovery::norm(f)));
    }
    Ok(focuses)
}

pub(super) async fn discovery_hovers(
    store: &PgStore,
    user: &str,
    lang: &str,
    episode: &str,
) -> anyhow::Result<crate::watch_discovery::HoverHistory> {
    let mut history = crate::watch_discovery::HoverHistory::default();
    let cues = sqlx::query(include_str!("watch_discovery_cues.sql"))
        .bind(user)
        .bind(lang)
        .bind(episode)
        .fetch_all(&store.pool)
        .await?;
    for cue in cues {
        if let Some(start) = cue.get::<Option<i64>, _>("start_ms") {
            history.starts.insert(start);
        }
        if let Some(text) = cue.get::<Option<String>, _>("line_text") {
            history.untimed.insert(crate::watch_discovery::norm(&text));
        }
    }
    let rows = sqlx::query(include_str!("watch_discovery_hovers.sql"))
        .bind(user)
        .bind(lang)
        .fetch_all(&store.pool)
        .await?;
    for row in rows {
        history
            .choices
            .push(crate::watch_discovery::hover_choice(&fold_item(row)?));
    }
    Ok(history)
}

// Admissions can change through a normal grade or the explicit admit action.
// Fold only discovery items that could have entered practice in this interval.
pub(super) async fn discoveries_used(
    connection: &mut sqlx::PgConnection,
    user: &str,
    start: i64,
    end: i64,
) -> anyhow::Result<usize> {
    let rows = sqlx::query(include_str!("watch_discovery_usage.sql"))
        .bind(user)
        .bind(start)
        .bind(end)
        .fetch_all(connection)
        .await?;
    let mut used = 0;
    for row in rows {
        if crate::watch_review::discovery_in_day(&fold_item(row)?, start, end) {
            used += 1;
        }
    }
    Ok(used)
}

// The caller holds the learner's admission lock for this entire check and
// the subsequent write. Only possible duplicates need their history folded.
pub(super) async fn check_admission(
    connection: &mut sqlx::PgConnection,
    user: &str,
    candidate: &WatchItem,
    at: i64,
    daily_limit: usize,
) -> anyhow::Result<()> {
    let key = crate::watch_discovery::norm(&candidate.focus);
    if !key.is_empty() {
        let rows = sqlx::query(include_str!("watch_admission_points.sql"))
            .bind(user)
            .bind(&candidate.id)
            .bind(&candidate.lang)
            .bind(&key)
            .fetch_all(&mut *connection)
            .await?;
        let ids: Vec<String> = rows
            .into_iter()
            .filter(|r| {
                r.get::<Option<&str>, _>("meaning").map(str::trim)
                    == Some(candidate.meaning.trim())
                    && crate::watch_discovery::norm(r.get("focus")) == key
            })
            .map(|r| r.get("id"))
            .collect();
        if !ids.is_empty() {
            let matches = sqlx::query(
                "SELECT w.payload, w.due_at_ms, w.dismissed, ARRAY(
                    SELECT a.payload FROM watch_review_actions a
                    WHERE a.user_id=w.user_id AND a.item_id=w.id ORDER BY a.seq
                 ) AS actions FROM watch_review w
                 WHERE w.user_id=$1 AND w.id=ANY($2)",
            )
            .bind(user)
            .bind(&ids)
            .fetch_all(&mut *connection)
            .await?;
            for row in matches {
                anyhow::ensure!(
                    !crate::watch_review::competing_point(
                        candidate,
                        &fold_item(row)?
                    ),
                    crate::watch_review::DUPLICATE_POINT,
                );
            }
        }
    }
    let start = at.div_euclid(86_400_000) * 86_400_000;
    let end = start + 86_400_000;
    let discovery = candidate.kind == "discovery";
    let used = if discovery {
        let count = discoveries_used(connection, user, start, end).await?;
        count.saturating_sub(usize::from(
            crate::watch_review::discovery_in_day(candidate, start, end),
        ))
    } else {
        let count: i64 =
            sqlx::query_scalar(include_str!("watch_admission_usage.sql"))
                .bind(user)
                .bind(start)
                .bind(end)
                .fetch_one(connection)
                .await?;
        count as usize
    };
    crate::watch_review::admission_allowance(discovery, used, daily_limit)
        .map_err(anyhow::Error::msg)
}

// Backfill older captures in small batches using exactly the same action fold
// as grading. The cache holds scheduling fields, never a second transcript.
async fn project_batch(
    tx: &mut Transaction<'_, Postgres>,
    user: &str,
    lang: &str,
) -> anyhow::Result<bool> {
    let rows = sqlx::query(
        "SELECT id,payload,due_at_ms,dismissed FROM watch_review
             WHERE user_id=$1 AND shelf IS NULL AND payload::jsonb->>'lang'=$2
             ORDER BY id LIMIT 128 FOR UPDATE",
    )
    .bind(user)
    .bind(lang)
    .fetch_all(&mut **tx)
    .await?;
    if rows.is_empty() {
        return Ok(true);
    }
    let mut items = HashMap::new();
    for row in rows {
        let mut item: WatchItem = serde_json::from_str(row.get("payload"))?;
        item.due_at_ms = row.get("due_at_ms");
        item.dismissed = row.get("dismissed");
        items.insert(row.get::<String, _>("id"), item);
    }
    let ids: Vec<_> = items.keys().cloned().collect();
    let actions: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM watch_review_actions
             WHERE user_id=$1 AND item_id=ANY($2) ORDER BY seq",
    )
    .bind(user)
    .bind(&ids)
    .fetch_all(&mut **tx)
    .await?;
    for raw in actions {
        let action: WatchAction = serde_json::from_str(&raw)?;
        if let Some(item) = items.get_mut(&action.item_id) {
            let _ = apply_action(item, &action);
        }
    }
    let projected: Vec<_> = ids
        .iter()
        .map(|id| projection(&items[id]).to_string())
        .collect();
    sqlx::query(
        "UPDATE watch_review w SET shelf=v.data::jsonb
             FROM UNNEST($2::text[],$3::text[]) AS v(id,data)
             WHERE w.user_id=$1 AND w.id=v.id",
    )
    .bind(user)
    .bind(&ids)
    .bind(&projected)
    .execute(&mut **tx)
    .await?;
    Ok(ids.len() < 128)
}

pub(super) async fn browse(
    store: &PgStore,
    user: &str,
    q: &BrowseQuery,
    now: i64,
) -> anyhow::Result<Page> {
    for attempt in 0..3 {
        match read_page(store, user, q, now).await {
            Err(e)
                if attempt < 2
                    && e.downcast_ref::<sqlx::Error>()
                        .and_then(sqlx::Error::as_database_error)
                        .and_then(|d| d.code())
                        .as_deref()
                        == Some("40001") =>
            {
                continue
            }
            result => return result,
        }
    }
    unreachable!()
}
async fn read_page(
    store: &PgStore,
    user: &str,
    q: &BrowseQuery,
    now: i64,
) -> anyhow::Result<Page> {
    let mut tx = store.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    let mut page = Page::default();
    if !project_batch(&mut tx, user, &q.lang).await? {
        // Commit each batch so large libraries can release their row locks.
        // A later visit or another worker can resume from the next batch.
        tx.commit().await?;
        page.preparing = true;
        return Ok(page);
    }
    if let Some(episode) = &q.episode {
        let cursor = match &q.after {
            Some(Cursor::Item(a, b, c)) => Some((*a, *b, c)),
            _ => None,
        };
        let raw: Vec<String> =
            sqlx::query_scalar(include_str!("watch_shelf_items.sql"))
                .bind(user)
                .bind(&q.lang)
                .bind(&q.show)
                .bind(episode)
                .bind(now)
                .bind(cursor.map(|v| v.0))
                .bind(cursor.map(|v| v.1))
                .bind(cursor.map(|v| v.2))
                .bind(q.limit as i64 + 1)
                .bind(&q.ids)
                .fetch_all(&mut *tx)
                .await?;
        page.items = raw
            .iter()
            .map(|r| serde_json::from_str(r))
            .collect::<Result<_, _>>()?;
    } else {
        let cursor = match &q.after {
            Some(Cursor::Episode(a, b, c)) => Some((a, b, c)),
            _ => None,
        };
        let rows = sqlx::query(include_str!("watch_shelf_episodes.sql"))
            .bind(user)
            .bind(&q.lang)
            .bind(now)
            .bind(&q.show)
            .bind(q.all)
            .bind(&q.query)
            .bind(cursor.map(|v| v.0))
            .bind(cursor.map(|v| v.1))
            .bind(cursor.map(|v| v.2))
            .bind(q.limit as i64 + 1)
            .bind(cursor.map(|v| sort_key(v.0)))
            .bind(cursor.map(|v| sort_key(v.1)))
            .fetch_all(&mut *tx)
            .await?;
        page.episodes = rows
            .into_iter()
            .map(|r| Episode {
                key: r.get("key"),
                show: r.get("show"),
                title: r.get("title"),
                saved: r.get("saved"),
                ready: r.get("ready"),
                next_due: r.get("next_due"),
            })
            .collect();
    }
    page.finish(q.limit);
    tx.commit().await?;
    Ok(page)
}
