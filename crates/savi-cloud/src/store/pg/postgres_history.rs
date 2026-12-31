use super::*;

pub(in crate::store) async fn pending_history_forms(
    store: &PgStore,
    user: &str,
    lang: &str,
) -> anyhow::Result<Vec<String>> {
    Ok(sqlx::query_scalar(
        "SELECT DISTINCT e.surface FROM token_encounters e
         WHERE e.user_id=$1 AND e.lang=$2 AND octet_length(e.surface)<=512
           AND e.encounter_context NOT IN
               ('review_production','review_comprehension')
           AND NOT EXISTS (SELECT 1 FROM word_history_forms f
               WHERE f.user_id=$1 AND f.lang=$2 AND f.surface=e.surface)
         ORDER BY e.surface LIMIT 501",
    )
    .bind(user)
    .bind(lang)
    .fetch_all(&store.pool)
    .await?)
}

pub(in crate::store) async fn index_history_forms(
    store: &PgStore,
    user: &str,
    lang: &str,
    forms: Vec<(String, Option<String>)>,
) -> anyhow::Result<()> {
    let (surfaces, lemmas): (Vec<_>, Vec<_>) = forms.into_iter().unzip();
    sqlx::query(
        "INSERT INTO word_history_forms (user_id, lang, surface, lemma)
         SELECT $1, $2, surface, lemma FROM
           UNNEST($3::text[], $4::text[]) AS f(surface,lemma)
         ON CONFLICT DO NOTHING",
    )
    .bind(user)
    .bind(lang)
    .bind(surfaces)
    .bind(lemmas)
    .execute(&store.pool)
    .await?;
    Ok(())
}

pub(in crate::store) async fn history_cutoff(
    store: &PgStore,
    user: &str,
    lang: &str,
    term: &str,
    clear: Option<i64>,
) -> anyhow::Result<Option<i64>> {
    if let Some(through) = clear {
        let mut tx = store.pool.begin().await?;
        // Serialize the cutoff with watch_review_action_with_history.
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 42))")
            .bind(user)
            .execute(&mut *tx)
            .await?;
        let cutoff: i64 = sqlx::query_scalar(
            "INSERT INTO word_history_clears (user_id, lang, term, through_ms)
             VALUES ($1,$2,$3,$4)
             ON CONFLICT (user_id,lang,term) DO UPDATE
                SET through_ms=GREATEST(
                    word_history_clears.through_ms, excluded.through_ms)
             RETURNING through_ms",
        )
        .bind(user)
        .bind(lang)
        .bind(term)
        .bind(through)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query(
            "DELETE FROM word_history_checks
            WHERE user_id=$1 AND lang=$2 AND term=$3 AND at_ms <= $4",
        )
        .bind(user)
        .bind(lang)
        .bind(term)
        .bind(cutoff)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(Some(cutoff));
    }
    Ok(sqlx::query_scalar(
        "SELECT through_ms FROM word_history_clears
         WHERE user_id=$1 AND lang=$2 AND term=$3",
    )
    .bind(user)
    .bind(lang)
    .bind(term)
    .fetch_optional(&store.pool)
    .await?)
}

pub(in crate::store) async fn history_checks(
    store: &PgStore,
    user: &str,
    lang: &str,
    term: &str,
) -> anyhow::Result<Vec<crate::watch_review::LineCheck>> {
    let rows = sqlx::query(
        "WITH checks AS (
            SELECT c.action_id,a.item_id,c.direction,c.rating,c.at_ms
            FROM word_history_checks c JOIN watch_review_actions a
              ON a.user_id=c.user_id AND a.id=c.action_id
            WHERE c.user_id=$1 AND c.lang=$2 AND c.term=$3
        )
        (SELECT * FROM checks ORDER BY at_ms DESC,action_id DESC LIMIT 100)
        UNION (SELECT * FROM checks ORDER BY at_ms,action_id LIMIT 1)
        ORDER BY at_ms DESC,action_id DESC",
    )
    .bind(user)
    .bind(lang)
    .bind(term)
    .fetch_all(&store.pool)
    .await?;
    Ok(rows
        .iter()
        .map(|row| crate::watch_review::LineCheck {
            id: row.get("action_id"),
            item_id: row.get("item_id"),
            direction: row.get("direction"),
            rating: row.get("rating"),
            at: row.get("at_ms"),
        })
        .collect())
}

pub(in crate::store) async fn word_history(
    store: &PgStore,
    user: &str,
    lang: &str,
    term: &str,
) -> anyhow::Result<(Vec<TokenEncounter>, Vec<ReviewEvent>)> {
    // Preserve the very first encounter for the date header even when
    // the returned timeline only shows the newest hundred.
    let encounters = sqlx::query(
        "WITH hits AS (
            SELECT id,lang,surface,reading,pos,source,encounter_context,
                   gloss,hover_dwell_ms,occurred_at_ms,created_at_ms
            FROM token_encounters
            WHERE user_id=$1 AND lang=$2
              AND (surface=$3 OR surface IN (
                 SELECT surface FROM word_history_forms
                 WHERE user_id=$1 AND lang=$2 AND lemma=$3))
              AND encounter_context NOT IN
                  ('review_production','review_comprehension')
              AND NOT EXISTS (SELECT 1 FROM word_history_clears
                 WHERE user_id=$1 AND lang=$2 AND term=$3
                   AND through_ms >= token_encounters.occurred_at_ms)
         )
         (SELECT * FROM hits ORDER BY occurred_at_ms DESC,id DESC LIMIT 100)
         UNION
         (SELECT * FROM hits ORDER BY occurred_at_ms,id LIMIT 1)
         ORDER BY occurred_at_ms DESC,id DESC",
    )
    .bind(user)
    .bind(lang)
    .bind(term)
    .fetch_all(&store.pool)
    .await?;
    let ratings = sqlx::query(
        "WITH hits AS (
            SELECT id,lang,lemma,sense_key,gloss,direction,rating,
                   selection,occurred_at_ms,created_at_ms
            FROM review_events
            WHERE user_id=$1 AND lang=$2 AND lemma=$3 AND rating BETWEEN 1 AND 4
              AND NOT EXISTS (SELECT 1 FROM word_history_clears
                 WHERE user_id=$1 AND lang=$2 AND term=$3
                   AND through_ms >= review_events.occurred_at_ms)
         )
         (SELECT * FROM hits ORDER BY occurred_at_ms DESC,id DESC LIMIT 100)
         UNION
         (SELECT * FROM hits ORDER BY occurred_at_ms,id LIMIT 1)
         ORDER BY occurred_at_ms DESC,id DESC",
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
