use super::*;

pub(in crate::store) async fn review_imported(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM review_baseline_imports WHERE \
             user_id=$1)",
    )
    .bind(user)
    .fetch_one(&store.pool)
    .await?)
}
pub(in crate::store) async fn review_reconcile(
    store: &PgStore,
    job: &crate::review_pipeline::Job,
) -> anyhow::Result<()> {
    let mut tx = store.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,42))")
        .bind(&job.user)
        .execute(&mut *tx)
        .await?;
    reconcile_ready(&mut tx, job).await?;
    tx.commit().await?;
    Ok(())
}
pub(in crate::store) async fn review_provider_run(
    store: &PgStore,
    job: &crate::review_pipeline::Job,
    run: crate::review_pipeline::brainbase::Run,
) -> anyhow::Result<bool> {
    let mut tx = store.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,42))")
        .bind(&job.user)
        .execute(&mut *tx)
        .await?;
    let spent: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM \
         review_analysis_jobs WHERE user_id=$1 AND \
         (payload::jsonb->'providerRun'->>'startedAtMs')::bigint >= $2",
    )
    .bind(&job.user)
    .bind(run.started_at_ms - 3600000)
    .fetch_one(&mut *tx)
    .await?;
    let changed = sqlx::query(
        "UPDATE review_analysis_jobs SET \
        payload=jsonb_set(payload::jsonb,'{providerRun}',\
        $1::jsonb)::text WHERE user_id=$2 AND id=$3 AND lease=$4 AND \
        status='running' AND ($5 OR payload::jsonb->'providerRun' IS \
        DISTINCT FROM 'null'::jsonb AND payload::jsonb ? \
        'providerRun') AND ($6 OR \
        COALESCE(payload::jsonb->'providerRun',\
        'null'::jsonb)='null'::jsonb)",
    )
    .bind(serde_json::to_string(&run)?)
    .bind(&job.user)
    .bind(&job.id)
    .bind(&job.lease)
    .bind(spent < 10)
    .bind(run.thread_id.is_some())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    Ok(changed == 1)
}
pub(in crate::store) async fn review_retry_failed(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<u64> {
    let sources = sqlx::query(
        "UPDATE review_reading_sources SET \
         blocked=false,available_at=0 WHERE user_id=$1 AND blocked",
    )
    .bind(user)
    .execute(&store.pool)
    .await?
    .rows_affected();
    Ok(sources
        + sqlx::query(
            "UPDATE review_analysis_jobs SET \
        status='queued',attempts=0,available_at=0,lease='',\
        payload=(payload::jsonb-'error')::text WHERE user_id=$1 AND \
        status IN ('failed','deferred')",
        )
        .bind(user)
        .execute(&store.pool)
        .await?
        .rows_affected())
}
pub(in crate::store) async fn review_retry(
    store: &PgStore,
    user: &str,
    id: &str,
) -> anyhow::Result<bool> {
    Ok(sqlx::query(
        "UPDATE review_analysis_jobs SET status='queued',\
        attempts=0,available_at=0,lease='',\
        payload=(payload::jsonb-'error')::text WHERE user_id=$1 AND \
        id=$2 AND status IN ('failed','retry')",
    )
    .bind(user)
    .bind(id)
    .execute(&store.pool)
    .await?
    .rows_affected()
        == 1)
}
pub(in crate::store) async fn review_ingest_reading(
    store: &PgStore,
    now: i64,
) -> anyhow::Result<bool> {
    use crate::review_pipeline::ingestion;
    let mut tx = store.pool.begin().await?;
    let row = sqlx::query(
        "WITH next_source AS MATERIALIZED (
            SELECT q.* FROM review_reading_sources q
            JOIN settings s ON s.user_id=q.user_id
              AND s.key='saviBackgroundReview'
              AND s.value_type='bool' AND s.value='true'
            WHERE q.available_at<=$1
              AND q.next_sentence<q.total_sentences
            ORDER BY q.available_at,q.user_id,q.document_id
            FOR UPDATE OF q SKIP LOCKED LIMIT 1
         )
         SELECT q.user_id,q.document_id,q.next_sentence,
            q.total_sentences AS total,doc.body->>'title' AS title,
            doc.body->>'author' AS author,
            (SELECT jsonb_agg(e.value ORDER BY e.n)::text
             FROM jsonb_array_elements(doc.body->'sentences')
             WITH ORDINALITY e(value,n)
             WHERE e.n>GREATEST(0,q.next_sentence-3)
               AND e.n<=q.next_sentence+25) AS sentences
         FROM next_source q JOIN reading_documents d
           ON d.user_id=q.user_id AND d.id=q.document_id
         CROSS JOIN LATERAL (SELECT
            public.review_reading_json(d.document) AS body OFFSET 0
         ) doc",
    )
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row else { return Ok(false) };
    let user: String = row.get("user_id");
    let id: String = row.get("document_id");
    let offset = row.get::<i32, _>("next_sentence") as usize;
    let total = row.get::<i32, _>("total") as usize;
    // Match normal enqueue's account lock and global queue cap.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,42))")
        .bind(&user)
        .execute(&mut *tx)
        .await?;
    let sentences: Vec<crate::reading::Sentence> =
        serde_json::from_str(row.get("sentences"))?;
    let jobs = ingestion::jobs(
        &user,
        &id,
        row.get("title"),
        row.get::<Option<&str>, _>("author").unwrap_or("Reading"),
        offset,
        &sentences,
    );
    let ids: Vec<_> = jobs.iter().map(|j| j.id.clone()).collect();
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM \
         review_analysis_jobs WHERE user_id=$1 AND status IN \
         ('queued','retry','running','staged')",
    )
    .bind(&user)
    .fetch_one(&mut *tx)
    .await?;
    let existing: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM \
         review_analysis_jobs WHERE user_id=$1 AND id=ANY($2) AND \
         status IN ('queued','retry','running','staged')",
    )
    .bind(&user)
    .bind(&ids)
    .fetch_one(&mut *tx)
    .await?;
    if count + jobs.len() as i64 - existing > 10000 {
        sqlx::query(
            "UPDATE review_reading_sources SET \
             blocked=true,available_at=$3 WHERE user_id=$1 AND \
             document_id=$2",
        )
        .bind(&user)
        .bind(&id)
        .bind(now + 3600000)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(false);
    }
    for j in jobs {
        sqlx::query(
            "INSERT INTO review_analysis_jobs(user_id,id,\
            payload,interested,status) VALUES($1,$2,$3,false,'queued') \
            ON CONFLICT DO NOTHING",
        )
        .bind(&user)
        .bind(&j.id)
        .bind(serde_json::to_string(&j)?)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "UPDATE review_reading_sources SET \
         next_sentence=$3,available_at=0,blocked=false WHERE \
         user_id=$1 AND document_id=$2",
    )
    .bind(&user)
    .bind(&id)
    .bind((offset + ingestion::BATCH).min(total) as i32)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}
pub(in crate::store) async fn review_profile(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<serde_json::Value> {
    let total: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM review_vocabulary WHERE user_id=$1",
    )
    .bind(user)
    .fetch_one(&store.pool)
    .await?;
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT \
        json_build_object('id',id,'forms',forms[1:3],'source',\
        public.review_index_json(payload)->>'source','meaning',\
        left(public.review_index_json(payload)->>'meaning',256))::text \
        FROM \
        review_vocabulary WHERE user_id=$1 ORDER BY \
        (public.review_index_json(payload)->>'source' <> 'confirmed'),\
        id LIMIT 64",
    )
    .bind(user)
    .fetch_all(&store.pool)
    .await?;
    let mut sample = Vec::with_capacity(rows.len());
    for raw in rows {
        let mut row: serde_json::Value = serde_json::from_str(&raw)?;
        // Each character can use two code points in the projection.
        if let Some(text) = row["meaning"].as_str() {
            let decoded = crate::watch_shelf::display_label(text);
            row["meaning"] =
                decoded.chars().take(128).collect::<String>().into();
        }
        sample.push(row);
    }
    Ok(serde_json::json!({"recordCount":total,"sample":sample}))
}
pub(in crate::store) async fn review_view_revision(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<String> {
    let revision: Option<i64> = sqlx::query_scalar(
        "SELECT revision FROM review_view_revision WHERE user_id=$1",
    )
    .bind(user)
    .fetch_optional(&store.pool)
    .await?;
    Ok(revision.unwrap_or(0).to_string())
}
pub(in crate::store) async fn review_revision(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<i64> {
    Ok(sqlx::query_scalar(
        "SELECT revision FROM review_knowledge_revision WHERE \
             user_id=$1",
    )
    .bind(user)
    .fetch_optional(&store.pool)
    .await?
    .unwrap_or(0))
}
pub(in crate::store) async fn review_progress(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<Vec<serde_json::Value>> {
    let day = savi_core::event::now_ms().div_euclid(86_400_000);
    let account_limit = crate::review_pipeline::daily_limit(
        "SAVI_REVIEW_ACCOUNT_DAILY_ANALYSES",
        200,
    );
    let global_limit = crate::review_pipeline::daily_limit(
        "SAVI_REVIEW_GLOBAL_DAILY_ANALYSES",
        1000,
    );
    let rows = sqlx::query(
        "WITH budget AS (SELECT count(*) AS \
         total,count(*) FILTER(WHERE user_id=$1) AS account FROM \
         review_analysis_starts WHERE day=$2) SELECT episode_group AS \
         episode,CASE WHEN (status='retry' AND \
         reason_code='analysis_daily_budget') OR (status IN \
         ('queued','retry') AND NOT has_analysis AND NOT \
         has_provider_run AND (budget.account>=CASE WHEN interested \
         THEN $3 ELSE LEAST($3,GREATEST(1,$3*3/4)) END OR \
         budget.total>=CASE WHEN interested THEN $4 ELSE \
         LEAST($4,GREATEST(1,$4*3/4)) END)) THEN 'budget_wait' ELSE \
         status END AS status,count(*) AS count,min(available_at) AS \
         next FROM review_analysis_jobs CROSS JOIN budget WHERE \
         user_id=$1 GROUP BY 1,2 ORDER BY 1,2 LIMIT 200",
    )
    .bind(user)
    .bind(day)
    .bind(account_limit)
    .bind(global_limit)
    .fetch_all(&store.pool)
    .await?;
    let mut result: Vec<_> = rows
        .iter()
        .map(|r| {
            serde_json::json!({
                "episodeId":r.get::<String,
                _>("episode"),
                "status":r.get::<String,
                _>("status"),
                "count":r.get::<i64,
                _>("count"),
                "nextAttemptAtMs":r.get::<i64,
                _>("next")
            })
        })
        .collect();
    let sources = sqlx::query(
        "SELECT \
         document_id,total_sentences-next_sentence AS \
         remaining,blocked,available_at FROM review_reading_sources \
         WHERE user_id=$1 AND next_sentence<total_sentences ORDER BY \
         document_id LIMIT 100",
    )
    .bind(user)
    .fetch_all(&store.pool)
    .await?;
    result.extend(sources.iter().map(|r| {
        serde_json::json!({"episodeId":format!("reading:{}",
        r.get::<String,_>("document_id")),"status":if r.get::<bool,
        _>("blocked") {"source_blocked"}else{"source_pending"},
        "count":r.get::<i32,_>("remaining"),
        "nextAttemptAtMs":r.get::<i64,_>("available_at")})
    }));
    Ok(result)
}
pub(in crate::store) async fn review_recent(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<Vec<serde_json::Value>> {
    // Select metadata in SQL: never transfer sentence/context/analysis
    // payloads for a status poll.
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT \
        json_build_object('id',id,'episodeId',episode_group,'status',\
        status,'reasonCode',reason_code,'interested',interested)::text \
        FROM review_analysis_jobs WHERE user_id=$1 ORDER BY interested \
        DESC,available_at DESC,id LIMIT 100",
    )
    .bind(user)
    .fetch_all(&store.pool)
    .await?;
    rows.iter().map(|r| Ok(serde_json::from_str(r)?)).collect()
}
