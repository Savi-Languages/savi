use super::*;

pub(in crate::store) async fn word_history(
    store: &PgStore,
    user: &str,
    lang: &str,
    term: &str,
) -> anyhow::Result<(Vec<TokenEncounter>, Vec<ReviewEvent>)> {
    let encounters = sqlx::query(
        "SELECT id,lang,surface,reading,pos,source,encounter_context,
            gloss,hover_dwell_ms,occurred_at_ms,created_at_ms
         FROM (
           (SELECT * FROM token_encounters
            WHERE user_id=$1 AND lang=$2 AND surface=$3
            ORDER BY occurred_at_ms DESC, id DESC LIMIT 100)
           UNION ALL
           (SELECT * FROM token_encounters
            WHERE user_id=$1 AND lang=$2 AND surface<>$3
            ORDER BY occurred_at_ms DESC, id DESC LIMIT 500)
         ) AS candidates
         ORDER BY occurred_at_ms DESC, id DESC",
    )
    .bind(user)
    .bind(lang)
    .bind(term)
    .fetch_all(&store.pool)
    .await?;
    let ratings = sqlx::query(
        "SELECT id,lang,lemma,sense_key,gloss,direction,rating,
            selection,
            occurred_at_ms,created_at_ms
         FROM review_events
         WHERE user_id=$1 AND lang=$2 AND lemma=$3
         ORDER BY occurred_at_ms DESC, id DESC LIMIT 100",
    )
    .bind(user)
    .bind(lang)
    .bind(term)
    .fetch_all(&store.pool)
    .await?;
    Ok((
        encounters.iter().map(row_to_encounter).collect(),
        ratings.iter().map(row_to_review).collect(),
    ))
}

pub(in crate::store) async fn streams(
    store: &PgStore,
    user_id: &str,
    lang: &str,
) -> anyhow::Result<Streams> {
    store.deallocate_all().await?;
    let enc_rows = sqlx::query(
        "SELECT id, lang, surface, reading, pos, source, \
         encounter_context, gloss, hover_dwell_ms, occurred_at_ms, \
         created_at_ms
         FROM token_encounters WHERE user_id = $1 AND lang = $2 ORDER \
          BY occurred_at_ms ASC",
    )
    .bind(user_id)
    .bind(lang)
    .fetch_all(&store.pool)
    .await?;
    let act_rows = sqlx::query(
        "SELECT id, kind, lang, lemma, pos, source, interval_days, \
         occurred_at_ms, created_at_ms
         FROM learning_actions WHERE user_id = $1 AND lang = $2 ORDER \
          BY occurred_at_ms ASC",
    )
    .bind(user_id)
    .bind(lang)
    .fetch_all(&store.pool)
    .await?;
    let rev_rows = sqlx::query(
        "SELECT id, lang, lemma, sense_key, gloss, direction, rating, \
         selection, occurred_at_ms, created_at_ms
         FROM review_events WHERE user_id = $1 AND lang = $2 ORDER BY \
          occurred_at_ms ASC",
    )
    .bind(user_id)
    .bind(lang)
    .fetch_all(&store.pool)
    .await?;
    Ok((
        enc_rows.iter().map(row_to_encounter).collect(),
        act_rows.iter().map(row_to_action).collect(),
        rev_rows.iter().map(row_to_review).collect(),
    ))
}

pub(in crate::store) async fn streams_since(
    store: &PgStore,
    user_id: &str,
    lang: &str,
    after_seq: i64,
) -> anyhow::Result<StreamDelta> {
    let started = std::time::Instant::now();
    let mut tx = store
        .pool
        .begin_with("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .await?;
    // One MVCC snapshot: concurrent ingest cannot make the count and
    // the event streams describe different committed states.
    let enc_rows = sqlx::query(
        "SELECT id, lang, surface, reading, pos, source, \
             encounter_context, gloss, hover_dwell_ms, occurred_at_ms, \
             created_at_ms, seq
             FROM token_encounters WHERE user_id = $1 AND lang = $2 \
              AND seq > $3 ORDER BY occurred_at_ms ASC",
    )
    .bind(user_id)
    .bind(lang)
    .bind(after_seq)
    .persistent(false)
    .fetch_all(&mut *tx)
    .await?;
    let act_rows = sqlx::query(
        "SELECT id, kind, lang, lemma, pos, source, interval_days, \
             occurred_at_ms, created_at_ms, seq
             FROM learning_actions WHERE user_id = $1 AND lang = $2 \
              AND seq > $3 ORDER BY occurred_at_ms ASC",
    )
    .bind(user_id)
    .bind(lang)
    .bind(after_seq)
    .persistent(false)
    .fetch_all(&mut *tx)
    .await?;
    let rev_rows = sqlx::query(
        "SELECT id, lang, lemma, sense_key, gloss, direction, \
             rating, selection, occurred_at_ms, created_at_ms, seq
             FROM review_events WHERE user_id = $1 AND lang = $2 AND \
              seq > $3 ORDER BY occurred_at_ms ASC",
    )
    .bind(user_id)
    .bind(lang)
    .bind(after_seq)
    .persistent(false)
    .fetch_all(&mut *tx)
    .await?;
    let total_rows =
        // One aggregate over all three tables, so a skipped row is
        // caught however it was skipped. Each predicate rides the
        // existing (user_id, lang, occurred_at_ms) index.
        sqlx::query_scalar::<_, i64>(
            "SELECT (SELECT COUNT(*) FROM token_encounters WHERE \
             user_id = $1 AND lang = $2)
                  + (SELECT COUNT(*) FROM learning_actions  WHERE \
                   user_id = $1 AND lang = $2)
                  + (SELECT COUNT(*) FROM review_events     WHERE \
                   user_id = $1 AND lang = $2)",
        )
        .bind(user_id)
        .bind(lang)
        .persistent(false)
        .fetch_one(&mut *tx).await?;
    tx.commit().await?;
    crate::savi_info!(
        "db_read family=event_streams rows={} \
         data_row_bytes_estimate={} full={} elapsed_ms={}",
        enc_rows.len() + act_rows.len() + rev_rows.len(),
        data_row_bytes(&enc_rows)
            + data_row_bytes(&act_rows)
            + data_row_bytes(&rev_rows),
        after_seq == i64::MIN,
        started.elapsed().as_millis()
    );

    let max_seq = enc_rows
        .iter()
        .chain(act_rows.iter())
        .chain(rev_rows.iter())
        .map(|r| r.get::<i64, _>("seq"))
        .max()
        .unwrap_or(after_seq)
        .max(after_seq);

    Ok(StreamDelta {
        streams: (
            enc_rows.iter().map(row_to_encounter).collect(),
            act_rows.iter().map(row_to_action).collect(),
            rev_rows.iter().map(row_to_review).collect(),
        ),
        max_seq,
        total_rows,
    })
}

pub(in crate::store) async fn event_watermark(
    store: &PgStore,
    user_id: &str,
    lang: &str,
) -> anyhow::Result<(Option<i64>, i64)> {
    // ONE round trip, and deliberately NO `deallocate_all` before it.
    //
    // That call exists because Supabase's transaction pooler
    // multiplexes backends and sqlx's NAMED prepared statements collide
    // across them. `.persistent(false)` uses the unnamed statement
    // instead, which cannot collide — so this query needs no
    // slate-clearing, and the warm read path costs exactly one round
    // trip rather than two.
    //
    // Both halves come from one statement because the point is the
    // round trip, not the work: each is an index-only scan the server
    // does in single-digit milliseconds, while a second trip to ask the
    // other half would cost a full RTT.
    let row: (Option<i64>, i64) = sqlx::query_as(
        "SELECT GREATEST(
                  (SELECT MAX(seq) FROM token_encounters WHERE user_id \
                   = $1 AND lang = $2),
                  (SELECT MAX(seq) FROM learning_actions  WHERE \
                   user_id = $1 AND lang = $2),
                  (SELECT MAX(seq) FROM review_events     WHERE \
                   user_id = $1 AND lang = $2)
                ),
                (SELECT COUNT(*) FROM token_encounters WHERE user_id = \
                 $1 AND lang = $2)
              + (SELECT COUNT(*) FROM learning_actions  WHERE user_id \
               = $1 AND lang = $2)
              + (SELECT COUNT(*) FROM review_events     WHERE user_id \
               = $1 AND lang = $2)",
    )
    .bind(user_id)
    .bind(lang)
    .persistent(false)
    .fetch_one(&store.pool)
    .await?;
    Ok(row)
}

pub(in crate::store) async fn reviewed_lemmas_since(
    store: &PgStore,
    user_id: &str,
    lang: &str,
    since_ms: i64,
) -> anyhow::Result<Vec<String>> {
    // Rides `idx_rev_user_lang (user_id, lang, occurred_at_ms)`
    // exactly. DISTINCT rather than COUNT(DISTINCT) since SV-10: the
    // caller unions these with the words practised in a scene, and two
    // counts cannot be unioned. A day of reviews is a few hundred short
    // rows.
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT lemma FROM review_events
         WHERE user_id = $1 AND lang = $2 AND occurred_at_ms >= $3",
    )
    .bind(user_id)
    .bind(lang)
    .bind(since_ms)
    .persistent(false)
    .fetch_all(&store.pool)
    .await?;
    Ok(rows)
}

pub(in crate::store) async fn scene_practice_surfaces_since(
    store: &PgStore,
    user_id: &str,
    lang: &str,
    since_ms: i64,
) -> anyhow::Result<Vec<String>> {
    // Rides `idx_enc_user_lang (user_id, lang, occurred_at_ms)`; the
    // source filter is a scan of one day's encounters, not of the log.
    // The two LIKEs mirror `is_scene_production` — keep them together.
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT surface FROM token_encounters
         WHERE user_id = $1 AND lang = $2 AND occurred_at_ms >= $3
           AND (source LIKE 'chat:spoken:%' OR source LIKE \
            'chat:echo:%')",
    )
    .bind(user_id)
    .bind(lang)
    .bind(since_ms)
    .persistent(false)
    .fetch_all(&store.pool)
    .await?;
    Ok(rows)
}
