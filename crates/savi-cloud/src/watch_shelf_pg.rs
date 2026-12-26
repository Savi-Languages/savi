use super::PgStore;
use crate::watch_review::{apply_action, WatchAction, WatchItem};
use crate::watch_shelf::{
    db_label, display_label, projection, sort_key, BrowseQuery, Cursor,
    Episode, Page,
};
use serde::Serialize;
use serde_json::{Map, Value};
use sqlx::{PgPool, Postgres, Row, Transaction};
use std::collections::BTreeMap;
use tokio::sync::Semaphore;

const BATCH: usize = 256;
static BACKFILLS: Semaphore = Semaphore::const_new(1);

#[derive(Serialize)]
struct Pending {
    id: String,
    version: String,
    shelf: Value,
}

// Read only missing projections in one consistent snapshot. Drop the original
// subtitle bodies after each batch; keep only the compact fields for paging.
async fn missing_batch(
    tx: &mut Transaction<'_, Postgres>,
    user: &str,
    after: Option<&str>,
) -> anyhow::Result<Vec<Pending>> {
    let rows = sqlx::query(
        r#"SELECT id, payload, due_at_ms, dismissed, xmin::text AS version
           FROM watch_review
           WHERE user_id=$1 AND (shelf->'lineStartMs') IS NULL
             AND ($2::text IS NULL OR id COLLATE "C" > $2)
           ORDER BY id COLLATE "C" LIMIT $3"#,
    )
    .bind(user)
    .bind(after)
    .bind(BATCH as i64)
    .fetch_all(&mut **tx)
    .await?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let mut items = BTreeMap::new();
    for row in rows {
        let mut item: WatchItem = serde_json::from_str(row.get("payload"))?;
        item.due_at_ms = row.get("due_at_ms");
        item.dismissed = row.get("dismissed");
        items.insert(
            row.get::<String, _>("id"),
            (item, row.get::<String, _>("version")),
        );
    }
    let ids: Vec<_> = items.keys().collect();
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
        if let Some((item, _)) = items.get_mut(&action.item_id) {
            let _ = apply_action(item, &action);
        }
    }
    Ok(items
        .into_iter()
        .map(|(id, (item, version))| Pending {
            id,
            version,
            shelf: projection(&item),
        })
        .collect())
}

async fn persist(
    tx: &mut Transaction<'_, Postgres>,
    user: &str,
    batch: &[Pending],
) -> anyhow::Result<u64> {
    if batch.is_empty() {
        return Ok(0);
    }
    // xmin guards against intervening grades. Skip active writers so reads
    // can still return the snapshot they already built.
    let result = sqlx::query(
        r#"WITH locked AS (
             SELECT w.id, p.shelf FROM watch_review w
             JOIN jsonb_to_recordset($2::text::jsonb)
               AS p(id text, version text, shelf jsonb) ON w.id=p.id
             WHERE w.user_id=$1 AND w.xmin::text=p.version
               AND (w.shelf->'lineStartMs') IS NULL
             ORDER BY w.id COLLATE "C" FOR UPDATE OF w SKIP LOCKED
           )
           UPDATE watch_review w SET shelf=locked.shelf FROM locked
           WHERE w.user_id=$1 AND w.id=locked.id"#,
    )
    .persistent(false)
    .bind(user)
    .bind(serde_json::to_string(batch)?)
    .execute(&mut **tx)
    .await?;
    Ok(result.rows_affected())
}

async fn persist_pending(
    pool: &PgPool,
    user: &str,
    pending: &[Pending],
) -> anyhow::Result<usize> {
    let mut tx = pool.begin().await?;
    sqlx::raw_sql(
        "SET LOCAL lock_timeout = '100ms';
         SET LOCAL statement_timeout = '1s'",
    )
    .execute(&mut *tx)
    .await?;
    let mut saved = 0;
    for batch in pending.chunks(BATCH) {
        saved += persist(&mut tx, user, batch).await? as usize;
    }
    tx.commit().await?;
    Ok(saved)
}

// Start before the service accepts requests and resume on any later cache
// miss (for example, rows saved by an older instance during a rolling deploy).
pub(super) fn start_backfill(pool: PgPool) {
    let Ok(permit) = BACKFILLS.try_acquire() else {
        return;
    };
    tokio::spawn(async move {
        let _permit = permit;
        loop {
            match backfill_batch(&pool).await {
                Ok(true) => continue,
                Ok(false) => break,
                Err(error) => {
                    crate::savi_warn!(
                        "Review shelf backfill interrupted: {error}"
                    );
                    break;
                }
            }
        }
    });
}

async fn backfill_batch(pool: &PgPool) -> anyhow::Result<bool> {
    let mut tx = pool.begin().await?;
    // Only one Cloud Run instance needs to scan the shared backlog at a time.
    let acquired: bool =
        sqlx::query_scalar("SELECT pg_try_advisory_xact_lock($1)")
            .bind(0x5341_5649_5256_5701_i64)
            .fetch_one(&mut *tx)
            .await?;
    if !acquired {
        tx.commit().await?;
        return Ok(false);
    }
    sqlx::query("SET LOCAL lock_timeout = '1s'")
        .execute(&mut *tx)
        .await?;
    let user: Option<String> = sqlx::query_scalar(
        r#"SELECT user_id FROM watch_review WHERE (shelf->'lineStartMs') IS NULL
           ORDER BY user_id, id COLLATE "C" LIMIT 1"#,
    )
    .fetch_optional(&mut *tx)
    .await?;
    let Some(user) = user else {
        tx.commit().await?;
        return Ok(false);
    };
    let batch = missing_batch(&mut tx, &user, None).await?;
    let saved = persist(&mut tx, &user, &batch).await?;
    tx.commit().await?;
    Ok(saved > 0)
}

pub(super) async fn browse(
    store: &PgStore,
    user: &str,
    q: &BrowseQuery,
    now: i64,
) -> anyhow::Result<Page> {
    let mut tx = store.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let mut pending: Vec<Pending> = Vec::new();
    loop {
        let after = pending.last().map(|p| p.id.as_str());
        let batch = missing_batch(&mut tx, user, after).await?;
        let complete = batch.len() < BATCH;
        pending.extend(batch);
        if complete {
            break;
        }
    }
    let overlay = serde_json::to_string(&pending)?;
    let mut page = Page::default();
    if let Some(episode) = &q.episode {
        let cursor = match &q.after {
            Some(Cursor::Item(a, b, c)) => Some((*a, *b, c)),
            _ => None,
        };
        let rows = sqlx::query(concat!(
            include_str!("watch_shelf_rows.sql"),
            include_str!("watch_shelf_items.sql")
        ))
        .bind(user)
        .bind(&overlay)
        .bind(db_label(&q.lang))
        .bind(q.show.as_deref().map(db_label))
        .bind(episode)
        .bind(now)
        .bind(cursor.map(|v| v.0))
        .bind(cursor.map(|v| v.1))
        .bind(cursor.map(|v| v.2))
        .bind(q.limit as i64 + 1)
        .bind(&q.ids)
        .fetch_all(&mut *tx)
        .await?;
        for row in rows {
            let mut item: Map<String, Value> =
                serde_json::from_str(row.get("payload"))?;
            let review: Map<String, Value> =
                serde_json::from_str(row.get("review"))?;
            item.extend(review);
            page.items
                .push(serde_json::from_value(Value::Object(item))?);
        }
    } else if q.shows {
        let after = match &q.after {
            Some(Cursor::Show(name)) => Some(name.as_str()),
            _ => None,
        };
        let names: Vec<String> = sqlx::query_scalar(concat!(
            include_str!("watch_shelf_rows.sql"),
            include_str!("watch_shelf_groups.sql"),
            r#"SELECT show COLLATE "C" FROM episodes WHERE ($6 OR ready > 0)
               AND ($7 = '' OR strpos(names[3], $7) > 0)
               AND ($8::text IS NULL
                    OR (sort_show, show COLLATE "C") > ($9, $8))
               GROUP BY sort_show, show COLLATE "C"
               ORDER BY sort_show, show COLLATE "C" LIMIT $10"#
        ))
        .bind(user)
        .bind(&overlay)
        .bind(db_label(&q.lang))
        .bind(now)
        .bind(None::<String>)
        .bind(q.all)
        .bind(&q.query)
        .bind(after.map(db_label))
        .bind(after.map(sort_key))
        .bind(q.limit as i64 + 1)
        .fetch_all(&mut *tx)
        .await?;
        page.shows = Some(names.iter().map(|s| display_label(s)).collect());
    } else {
        let cursor = match &q.after {
            Some(Cursor::Episode(a, b, c)) => Some((a, b, c)),
            _ => None,
        };
        let rows = sqlx::query(concat!(
            include_str!("watch_shelf_rows.sql"),
            include_str!("watch_shelf_groups.sql"),
            include_str!("watch_shelf_episodes.sql")
        ))
        .bind(user)
        .bind(&overlay)
        .bind(db_label(&q.lang))
        .bind(now)
        .bind(q.show.as_deref().map(db_label))
        .bind(q.all)
        .bind(&q.query)
        .bind(cursor.map(|v| db_label(v.0)))
        .bind(cursor.map(|v| db_label(v.1)))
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
                show: display_label(r.get("show")),
                title: display_label(r.get("title")),
                saved: r.get("saved"),
                ready: r.get("ready"),
                next_due: r.get("next_due"),
            })
            .collect();
    }
    page.finish(q.limit);
    tx.commit().await?;
    if !pending.is_empty() {
        // Reuse this request's work on the next page even when the background
        // backfill is busy. Rows skipped here can still be filled later.
        let fill = persist_pending(&store.pool, user, &pending);
        let budget = std::time::Duration::from_secs(1);
        match tokio::time::timeout(budget, fill).await {
            Ok(Ok(saved)) if saved == pending.len() => {}
            Ok(Ok(_)) | Err(_) => start_backfill(store.pool.clone()),
            Ok(Err(error)) => {
                crate::savi_warn!("Shelf projection write failed: {error}");
                start_backfill(store.pool.clone());
            }
        }
    }
    Ok(page)
}
