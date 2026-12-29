use super::*;

pub(in crate::store) async fn review_cue_job(
    store: &PgStore,
    user: &str,
    cue: &crate::review_pipeline::Job,
) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
    // Exact cue equality also guards hash collisions. The account/cue
    // expression index keeps this lookup independent of episode size.
    cue_job(&mut *store.pool.acquire().await?, user, cue).await
}
pub(in crate::store) async fn review_reserve_analysis(
    store: &PgStore,
    job: &crate::review_pipeline::Job,
    now: i64,
    account_limit: i64,
    global_limit: i64,
) -> anyhow::Result<bool> {
    let cap = |n: i64| {
        if job.interested {
            n
        } else {
            (n * 3 / 4).max(1).min(n)
        }
    };
    let (account_limit, global_limit) = (cap(account_limit), cap(global_limit));
    let mut tx = store.pool.begin().await?;
    sqlx::query(
        "SELECT \
        pg_advisory_xact_lock(hashtextextended('review-analysis-budget'\
        ,44))",
    )
    .execute(&mut *tx)
    .await?;
    let live: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM \
         review_analysis_jobs WHERE user_id=$1 AND id=$2 AND lease=$3 \
         AND status='running' AND available_at>$4)",
    )
    .bind(&job.user)
    .bind(&job.id)
    .bind(&job.lease)
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;
    if !live {
        return Ok(false);
    }
    let duplicate: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM \
         review_analysis_starts WHERE user_id=$1 AND lease=$2)",
    )
    .bind(&job.user)
    .bind(&job.lease)
    .fetch_one(&mut *tx)
    .await?;
    if duplicate {
        return Ok(true);
    }
    let day = now.div_euclid(86400000);
    let row = sqlx::query(
        "SELECT count(*) AS total,count(*) \
         FILTER(WHERE user_id=$1) AS account FROM \
         review_analysis_starts WHERE day=$2",
    )
    .bind(&job.user)
    .bind(day)
    .fetch_one(&mut *tx)
    .await?;
    if row.get::<i64, _>("account") >= account_limit
        || row.get::<i64, _>("total") >= global_limit
    {
        return Ok(false);
    }
    sqlx::query(
        "INSERT INTO review_analysis_starts(user_id,lease,day) \
         VALUES($1,$2,$3)",
    )
    .bind(&job.user)
    .bind(&job.lease)
    .bind(day)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM review_analysis_starts WHERE day<$1")
        .bind(day - 30)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(true)
}
pub(in crate::store) async fn review_enqueue(
    store: &PgStore,
    mut job: crate::review_pipeline::Job,
) -> anyhow::Result<String> {
    let mut tx = store.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,42))")
        .bind(&job.user)
        .execute(&mut *tx)
        .await?;
    if job.interested && job.status != "staged" {
        if let Some(current) = cue_job(&mut *tx, &job.user, &job).await? {
            job = current;
            job.interested = true;
        } else {
            let managed: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT \
                 1 FROM review_content_manifests WHERE user_id=$1 AND \
                 payload::jsonb->>'episodeId'=$2 AND \
                 payload::jsonb->>'deleted'='true')",
            )
            .bind(&job.user)
            .bind(job.line.episode_id.replace(':', "_"))
            .fetch_one(&mut *tx)
            .await?;
            if managed {
                job.status = "superseded".into();
                job.error = Some("source_changed".into());
            }
        }
    }
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM review_analysis_jobs WHERE \
             user_id=$1 AND id=$2)",
    )
    .bind(&job.user)
    .bind(&job.id)
    .fetch_one(&mut *tx)
    .await?;
    if !exists {
        // An abandoned partial upload must not permanently fill the
        // queue. Only uncommitted, uninterested staging expires.
        // Clients replay complete batches if a very old interrupted
        // upload is resumed.
        sqlx::query(
            "DELETE FROM review_analysis_jobs WHERE \
             (user_id,id) IN (SELECT j.user_id,j.id FROM \
             review_analysis_jobs j WHERE j.user_id=$1 AND \
             j.status='staged' AND NOT j.interested AND \
             j.created_at<$2 AND NOT EXISTS(SELECT 1 FROM \
             review_content_manifests m WHERE m.user_id=j.user_id AND \
             m.payload::jsonb->'analysisIds' ? j.id) ORDER BY \
             j.created_at LIMIT 1000 FOR UPDATE SKIP LOCKED)",
        )
        .bind(&job.user)
        .bind(savi_core::event::now_ms() - 86_400_000)
        .execute(&mut *tx)
        .await?;
        let count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM review_analysis_jobs WHERE \
                 user_id=$1 AND status IN \
                 ('queued','retry','running','staged')",
        )
        .bind(&job.user)
        .fetch_one(&mut *tx)
        .await?;
        anyhow::ensure!(
            count < if job.interested { 10500 } else { 10000 },
            "Analysis queue limit reached"
        );
        // Completed, unreferenced cache entries are expendable. Managed
        // source manifests remain intact; active work has its own cap.
        sqlx::query(
            "DELETE FROM review_analysis_jobs WHERE (user_id,\
            id) IN (SELECT user_id,id FROM review_analysis_jobs WHERE \
            user_id=$1 AND status IN ('ready','complete') AND \
            COALESCE(payload::jsonb->'providerRun',\
            'null'::jsonb)='null'::jsonb AND NOT EXISTS(SELECT 1 FROM \
            review_content_manifests m WHERE \
            m.user_id=review_analysis_jobs.user_id AND \
            m.payload::jsonb->'analysisIds' ? review_analysis_jobs.id) \
            AND (SELECT count(*) FROM review_analysis_jobs WHERE \
            user_id=$1)>=10000 ORDER BY available_at,id FOR UPDATE \
            SKIP LOCKED LIMIT 1)",
        )
        .bind(&job.user)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "INSERT INTO review_analysis_jobs(user_id,id,payload,\
        interested,status) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id,\
        id) DO UPDATE SET interested=review_analysis_jobs.interested \
        OR EXCLUDED.interested,status=CASE WHEN \
        review_analysis_jobs.status='paused' OR (EXCLUDED.interested \
        AND (review_analysis_jobs.status='staged' OR \
        (review_analysis_jobs.status='retry' AND \
        review_analysis_jobs.payload::jsonb->>'error'='analysis_daily_b\
        udget'))) THEN 'queued' ELSE review_analysis_jobs.status END,\
        attempts=CASE WHEN review_analysis_jobs.status='paused' OR \
        (EXCLUDED.interested AND (review_analysis_jobs.status='staged' \
        OR (review_analysis_jobs.status='retry' AND \
        review_analysis_jobs.payload::jsonb->>'error'='analysis_daily_b\
        udget'))) THEN 0 ELSE review_analysis_jobs.attempts END,\
        available_at=CASE WHEN review_analysis_jobs.status='paused' OR \
        (EXCLUDED.interested AND (review_analysis_jobs.status='staged' \
        OR (review_analysis_jobs.status='retry' AND \
        review_analysis_jobs.payload::jsonb->>'error'='analysis_daily_b\
        udget'))) THEN 0 ELSE review_analysis_jobs.available_at END",
    )
    .bind(&job.user)
    .bind(&job.id)
    .bind(serde_json::to_string(&job)?)
    .bind(job.interested)
    .bind(&job.status)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(job.id)
}
pub(in crate::store) async fn review_job(
    store: &PgStore,
    user: &str,
    id: &str,
) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
    sqlx::query("SELECT * FROM review_analysis_jobs WHERE user_id=$1 AND id=$2")
        .bind(user)
        .bind(id)
        .fetch_optional(&store.pool)
        .await?
        .as_ref()
        .map(review_job_row)
        .transpose()
}
pub(in crate::store) async fn review_claim(
    store: &PgStore,
    now: i64,
    lease_ms: i64,
    interested_only: bool,
) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
    let mut tx = store.pool.begin().await?;
    sqlx::query(
        "SELECT \
            pg_advisory_xact_lock(hashtextextended('review-worker-capac\
            ity',43))",
    )
    .execute(&mut *tx)
    .await?;
    let running: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM \
         review_analysis_jobs WHERE status='running' AND \
         available_at>$1",
    )
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;
    if running >= if interested_only { 4 } else { 3 } {
        return Ok(None);
    }
    sqlx::query(
        "UPDATE review_analysis_jobs SET status='failed' WHERE \
         status='running' AND attempts>=5 AND available_at<=$1",
    )
    .bind(now)
    .execute(&mut *tx)
    .await?;
    let account_limit = crate::review_pipeline::daily_limit(
        "SAVI_REVIEW_ACCOUNT_DAILY_ANALYSES",
        200,
    );
    let global_limit = crate::review_pipeline::daily_limit(
        "SAVI_REVIEW_GLOBAL_DAILY_ANALYSES",
        1000,
    );
    // Do not claim and rewrite thousands of jobs once the daily budget
    // is spent. Cached analyses/provider receipts can still complete.
    let row = sqlx::query(
        "WITH budget AS MATERIALIZED (SELECT user_id,\
        count(*) AS n FROM review_analysis_starts WHERE day=$5 GROUP \
        BY user_id), candidate AS (SELECT j.user_id,j.id FROM \
        review_analysis_jobs j WHERE available_at<=$1 AND (NOT $4 OR \
        interested) AND (attempts<5 OR status='paused' OR \
        (status='ready' AND has_analysis)) AND (status IN (\
        'queued','retry',\
        'running') OR (status='ready' AND interested) OR \
        (status='paused' AND EXISTS (SELECT 1 FROM settings s \
        WHERE s.user_id=j.user_id AND key='saviBackgroundReview' \
        AND value_type='bool' AND value='true') \
        AND (NOT interested OR EXISTS (SELECT 1 FROM settings s \
        WHERE s.user_id=j.user_id AND key='saviSavePausedHovers' \
        AND value_type='bool' AND value='true')) \
        AND (j.payload::jsonb->'requiresTranscriptSync'='false'::jsonb \
        OR EXISTS (SELECT 1 FROM settings s WHERE s.user_id=j.user_id \
        AND key='transcriptSync.enabled' AND value_type='bool' \
        AND value='true')))) AND \
        (has_analysis OR has_provider_run OR (COALESCE((SELECT n FROM \
        budget b WHERE b.user_id=j.user_id),0)<CASE WHEN interested \
        THEN $6 ELSE LEAST($6,GREATEST(1,$6*3/4)) END AND \
        COALESCE((SELECT sum(n) FROM budget),0)<CASE WHEN interested \
        THEN $7 ELSE LEAST($7,GREATEST(1,$7*3/4)) END)) ORDER BY \
        interested DESC,available_at,j.user_id,j.id FOR UPDATE OF j \
        SKIP LOCKED LIMIT 1) UPDATE review_analysis_jobs j SET \
        status='running',attempts=CASE WHEN j.status='paused' OR \
        j.status='ready' THEN 1 ELSE j.attempts+1 END,lease=$2,\
        available_at=$3 FROM candidate c WHERE j.user_id=c.user_id AND \
        j.id=c.id RETURNING j.*",
    )
    .bind(now)
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(now + lease_ms)
    .bind(interested_only)
    .bind(now.div_euclid(86400000))
    .bind(account_limit)
    .bind(global_limit)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    row.as_ref().map(review_job_row).transpose()
}
pub(in crate::store) async fn review_finish(
    store: &PgStore,
    job: &crate::review_pipeline::Job,
    analysis: Option<crate::review_pipeline::Analysis>,
    error: Option<String>,
    now: i64,
) -> anyhow::Result<bool> {
    let mut payload = job.clone();
    let disabled = error.as_deref() == Some("disabled");
    payload.analysis = if disabled {
        job.analysis.clone()
    } else {
        analysis
    };
    payload.error = error;
    let pending = payload.error.as_deref() == Some("provider_pending");
    let daily_wait = payload.error.as_deref() == Some("analysis_daily_budget");
    let budget_wait = daily_wait
        || payload.error.as_deref() == Some("provider_budget_or_stale_lease");
    if pending || budget_wait || payload.analysis.is_some() || disabled {
        payload.attempts = 0;
    }
    let status = if payload
        .error
        .as_deref()
        .is_some_and(crate::review_pipeline::brainbase::permanent)
    {
        "failed"
    } else if payload.error.as_deref() == Some("disabled") {
        "paused"
    } else if payload.error.as_deref() == Some("needs_context") {
        "deferred"
    } else if payload.analysis.is_some() {
        "ready"
    } else if payload.attempts >= 5 {
        "failed"
    } else {
        "retry"
    };
    let available = if daily_wait {
        (now.div_euclid(86400000) + 1) * 86400000
    } else if budget_wait {
        now + 60_000
    } else if pending {
        now + 10_000
    } else if payload.analysis.is_some() || disabled {
        now
    } else {
        now + 30_000 * (1_i64 << job.attempts.min(5))
    };
    let mut tx = store.pool.begin().await?;
    if status == "ready" {
        // Match publication lock order before locking the job.
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,42))")
            .bind(&job.user)
            .execute(&mut *tx)
            .await?;
    }
    let updated = sqlx::query(
        "UPDATE review_analysis_jobs SET \
        payload=jsonb_set($1::jsonb,'{providerRun}',\
            COALESCE(payload::jsonb->'providerRun',\
                'null'::jsonb))::text,status=$2,available_at=CASE \
                    WHEN $8 AND interested AND NOT $9 THEN $10 ELSE \
                        $3 END,attempts=$7 WHERE user_id=$4 AND id=$5 \
                            AND lease=$6 AND status='running' \
                            AND available_at>$10",
    )
    .bind(serde_json::to_string(&payload)?)
    .bind(status)
    .bind(available)
    .bind(&job.user)
    .bind(&job.id)
    .bind(&job.lease)
    .bind(payload.attempts)
    .bind(daily_wait)
    .bind(job.interested)
    .bind(now)
    .execute(&mut *tx)
    .await?
    .rows_affected()
        == 1;
    if updated && status == "ready" {
        reconcile_ready(&mut tx, job).await?;
    }
    tx.commit().await?;
    Ok(updated)
}
