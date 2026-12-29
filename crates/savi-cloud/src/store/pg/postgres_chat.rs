use super::*;

pub(in crate::store) async fn chat_session_put(
    store: &PgStore,
    user_id: &str,
    row: ChatSessionRow,
) -> anyhow::Result<ChatWrite<()>> {
    store.deallocate_all().await?;
    // Upsert: a scene is saved repeatedly as it is played, so every
    // save after the first would otherwise collide on the primary key.
    // The `WHERE` makes it refuse a tombstone in the same statement
    // that would otherwise overwrite it: no rows affected = deleted.
    let res = sqlx::query(
        "INSERT INTO chat_sessions
           (id, user_id, lang, title, goal, target_lemmas, \
            covered_lemmas,
            turn_count, outcome, object_key, part_count, started_at_ms,
            ended_at_ms, updated_at_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (user_id, id) DO UPDATE SET
           title = EXCLUDED.title,
           goal = EXCLUDED.goal,
           target_lemmas = EXCLUDED.target_lemmas,
           covered_lemmas = EXCLUDED.covered_lemmas,
           turn_count = EXCLUDED.turn_count,
           outcome = EXCLUDED.outcome,
           -- Where the head is NOW. A row saved before the head
           -- moved to `head.json` kept pointing at its old object
           -- after a re-save; reads and deletes no longer trust the
           -- column, but it should not lie either.
           object_key = EXCLUDED.object_key,
           -- Never DOWN. Re-planning a scene rewrites the head and
           -- calls this again; taking the incoming value would strand
           -- every turn already appended, unreadable and undeletable.
           part_count = GREATEST(chat_sessions.part_count, \
            EXCLUDED.part_count),
           ended_at_ms = EXCLUDED.ended_at_ms,
           updated_at_ms = EXCLUDED.updated_at_ms
         WHERE chat_sessions.deleted_at_ms IS NULL",
    )
    .bind(&row.id)
    .bind(user_id)
    .bind(&row.lang)
    .bind(&row.title)
    .bind(&row.goal)
    .bind(&row.target_lemmas)
    .bind(&row.covered_lemmas)
    .bind(row.turn_count)
    .bind(&row.outcome)
    .bind(&row.object_key)
    .bind(row.part_count)
    .bind(row.started_at_ms)
    .bind(row.ended_at_ms)
    .bind(row.updated_at_ms)
    .execute(&store.pool)
    .await?;
    Ok(if res.rows_affected() > 0 {
        ChatWrite::Done(())
    } else {
        ChatWrite::Deleted
    })
}

pub(in crate::store) async fn chat_session_append(
    store: &PgStore,
    user_id: &str,
    id: &str,
    turn: ChatTurnUpdate,
) -> anyhow::Result<ChatWrite<ChatSessionRow>> {
    store.deallocate_all().await?;
    let row = sqlx::query(
        "UPDATE chat_sessions SET
           covered_lemmas = $3,
           turn_count = $4,
           outcome = $5,
           part_count = GREATEST(part_count, $6),
           ended_at_ms = $7,
           updated_at_ms = $8
         WHERE user_id = $1 AND id = $2 AND deleted_at_ms IS NULL
         RETURNING id, lang, title, goal, target_lemmas, \
           covered_lemmas, turn_count, outcome, object_key, \
           part_count, started_at_ms, ended_at_ms, updated_at_ms, \
           deleted_at_ms",
    )
    .bind(user_id)
    .bind(id)
    .bind(&turn.covered_lemmas)
    .bind(turn.turn_count)
    .bind(&turn.outcome)
    .bind(turn.part_count)
    .bind(turn.ended_at_ms)
    .bind(turn.updated_at_ms)
    .fetch_optional(&store.pool)
    .await?;
    if let Some(row) = row {
        return Ok(ChatWrite::Done(row_to_chat_session(&row)));
    }
    // Refused: a tombstone or no row at all. On a tombstone the part
    // is still COUNTED, so a retried DELETE can remove it should the
    // caller's own cleanup of the object fail.
    let tomb = sqlx::query(
        "UPDATE chat_sessions SET part_count = GREATEST(part_count, $3)
         WHERE user_id = $1 AND id = $2 AND deleted_at_ms IS NOT NULL
         RETURNING id",
    )
    .bind(user_id)
    .bind(id)
    .bind(turn.part_count)
    .fetch_optional(&store.pool)
    .await?;
    Ok(if tomb.is_some() {
        ChatWrite::Deleted
    } else {
        ChatWrite::Missing
    })
}

pub(in crate::store) async fn chat_sessions(
    store: &PgStore,
    user_id: &str,
    lang: Option<&str>,
) -> anyhow::Result<Vec<ChatSessionRow>> {
    store.deallocate_all().await?;
    let rows = sqlx::query(
        "SELECT id, lang, title, goal, target_lemmas, covered_lemmas, \
         turn_count,
                outcome, object_key, part_count, started_at_ms, \
                 ended_at_ms, updated_at_ms, deleted_at_ms
         FROM chat_sessions
         WHERE user_id = $1 AND deleted_at_ms IS NULL
           AND ($2::text IS NULL OR lang = $2)
         ORDER BY started_at_ms DESC, id ASC",
    )
    .bind(user_id)
    .bind(lang)
    .fetch_all(&store.pool)
    .await?;
    Ok(rows.iter().map(row_to_chat_session).collect())
}

pub(in crate::store) async fn chat_session(
    store: &PgStore,
    user_id: &str,
    id: &str,
) -> anyhow::Result<Option<ChatSessionRow>> {
    store.deallocate_all().await?;
    let row = sqlx::query(
        "SELECT id, lang, title, goal, target_lemmas, covered_lemmas, \
         turn_count,
                outcome, object_key, part_count, started_at_ms, \
                 ended_at_ms, updated_at_ms, deleted_at_ms
         FROM chat_sessions WHERE user_id = $1 AND id = $2",
    )
    .bind(user_id)
    .bind(id)
    .fetch_optional(&store.pool)
    .await?;
    Ok(row.as_ref().map(row_to_chat_session))
}

pub(in crate::store) async fn chat_session_tombstone(
    store: &PgStore,
    user_id: &str,
    id: &str,
    at_ms: i64,
) -> anyhow::Result<Option<ChatSessionRow>> {
    store.deallocate_all().await?;
    // One statement, so a writer's conditional write is ordered
    // entirely before or entirely after it — and RETURNING reads the
    // `part_count` as of the stamp, which is every part a write that
    // won the race managed to count.
    let row = sqlx::query(
        "UPDATE chat_sessions SET
           deleted_at_ms = COALESCE(deleted_at_ms, $3),
           title = '', goal = '',
           target_lemmas = '', covered_lemmas = ''
         WHERE user_id = $1 AND id = $2
         RETURNING id, lang, title, goal, target_lemmas, \
           covered_lemmas, turn_count, outcome, object_key, \
           part_count, started_at_ms, ended_at_ms, updated_at_ms, \
           deleted_at_ms",
    )
    .bind(user_id)
    .bind(id)
    .bind(at_ms)
    .fetch_optional(&store.pool)
    .await?;
    Ok(row.as_ref().map(row_to_chat_session))
}
