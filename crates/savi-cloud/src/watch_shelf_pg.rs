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
    let Some(row) = row else {
        return Ok(None);
    };
    let mut item: WatchItem = serde_json::from_str(row.get("payload"))?;
    item.due_at_ms = row.get("due_at_ms");
    item.dismissed = row.get("dismissed");
    for raw in row.get::<Vec<String>, _>("actions") {
        let action = serde_json::from_str(&raw)?;
        let _ = apply_action(&mut item, &action);
    }
    Ok(Some(item))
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
