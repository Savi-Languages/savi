use super::*;

pub(in crate::store) async fn review_content(
    store: &PgStore,
    user: &str,
    source: &str,
) -> anyhow::Result<Option<crate::review_pipeline::content::Manifest>> {
    let raw: Option<String> = sqlx::query_scalar(
        "SELECT payload FROM \
         review_content_manifests WHERE user_id=$1 AND source_id=$2",
    )
    .bind(user)
    .bind(source)
    .fetch_optional(&store.pool)
    .await?;
    Ok(raw.as_deref().map(serde_json::from_str).transpose()?)
}
pub(in crate::store) async fn review_commit_content(
    store: &PgStore,
    user: &str,
    commit: &crate::review_pipeline::content::ContentCommit,
) -> anyhow::Result<Option<crate::review_pipeline::content::Manifest>> {
    use crate::review_pipeline::content::Manifest;
    let mut tx = store.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,42))")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    let raw: Option<String> = sqlx::query_scalar(
        "SELECT payload FROM \
         review_content_manifests WHERE user_id=$1 AND source_id=$2",
    )
    .bind(user)
    .bind(&commit.source_id)
    .fetch_optional(&mut *tx)
    .await?;
    let old: Option<Manifest> =
        raw.as_deref().map(serde_json::from_str).transpose()?;
    let next = commit.manifest(old.as_ref().map_or(1, |m| m.revision + 1));
    if old
        .as_ref()
        .is_some_and(|m| m.fingerprint == next.fingerprint)
    {
        return Ok(old);
    }
    if old.as_ref().map_or(0, |m| m.revision) != commit.expected_revision {
        return Ok(None);
    }
    let valid: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM \
         review_analysis_jobs WHERE user_id=$1 AND id=ANY($2) AND \
         replace(payload::jsonb->'line'->>'episodeId',':','_')=$3",
    )
    .bind(user)
    .bind(&next.analysis_ids)
    .bind(&next.episode_id)
    .fetch_one(&mut *tx)
    .await?;
    anyhow::ensure!(
        valid as usize == next.analysis_ids.len(),
        "Snapshot contains an unavailable or different episode cue"
    );
    sqlx::query(
        "INSERT INTO \
         review_content_manifests(user_id,source_id,payload) \
         VALUES($1,$2,$3) ON CONFLICT(user_id,source_id) DO UPDATE SET \
         payload=EXCLUDED.payload",
    )
    .bind(user)
    .bind(&next.source_id)
    .bind(serde_json::to_string(&next)?)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE review_analysis_jobs j SET interested=true \
        WHERE j.user_id=$1 AND j.id=ANY($2) AND EXISTS(SELECT 1 FROM \
        review_analysis_jobs h WHERE h.user_id=j.user_id AND \
        h.interested AND \
        replace(h.payload::jsonb->'line'->>'episodeId',':',\
        '_')=replace(j.payload::jsonb->'line'->>'episodeId',':','_') \
        AND \
        h.payload::jsonb->'line'->>'lineStartMs'=j.payload::jsonb->'lin\
        e'->>'lineStartMs' AND \
        h.payload::jsonb->'line'->>'lineText'=j.payload::jsonb->'line'-\
        >>'lineText' AND \
        h.payload::jsonb->'line'->>'lang'=j.payload::jsonb->'line'->>'l\
        ang')",
    )
    .bind(user)
    .bind(&next.analysis_ids)
    .execute(&mut *tx)
    .await?;
    let episodes = vec![
        next.episode_id.clone(),
        old.as_ref()
            .map_or_else(|| next.episode_id.clone(), |m| m.episode_id.clone()),
    ];
    sqlx::query(
        "UPDATE review_analysis_jobs j SET status='superseded',\
        lease='',payload=jsonb_set((payload::jsonb-'analysis'),\
        '{error}','\"source_changed\"'::jsonb)::text WHERE user_id=$1 \
        AND replace(payload::jsonb->'line'->>'episodeId',':',\
        '_')=ANY($2) AND NOT EXISTS(SELECT 1 FROM \
        review_content_manifests m WHERE m.user_id=j.user_id AND \
        m.payload::jsonb->'analysisIds' ? j.id) AND ($4 OR NOT \
        j.interested OR j.id=ANY($3) OR EXISTS(SELECT 1 FROM \
        review_analysis_jobs n WHERE n.user_id=j.user_id AND \
        n.id=ANY($5) AND \
        replace(n.payload::jsonb->'line'->>'episodeId',':',\
        '_')=replace(j.payload::jsonb->'line'->>'episodeId',':','_') \
        AND \
        n.payload::jsonb->'line'->>'lineStartMs'=j.payload::jsonb->'lin\
        e'->>'lineStartMs' AND \
        n.payload::jsonb->'line'->>'lineText'=j.payload::jsonb->'line'-\
        >>'lineText' AND \
        n.payload::jsonb->'line'->>'lang'=j.payload::jsonb->'line'->>'l\
        ang'))",
    )
    .bind(user)
    .bind(&episodes)
    .bind(
        old.as_ref()
            .map(|m| m.analysis_ids.clone())
            .unwrap_or_default(),
    )
    .bind(next.deleted)
    .bind(&next.analysis_ids)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE review_analysis_jobs SET status='queued',\
        lease='',attempts=0,available_at=0,\
        payload=(payload::jsonb-'error')::text WHERE user_id=$1 AND \
        id=ANY($2) AND status IN ('staged','superseded')",
    )
    .bind(user)
    .bind(&next.analysis_ids)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Some(next))
}
pub(in crate::store) async fn review_worker_heartbeat(
    store: &PgStore,
    now: i64,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO review_worker_health(singleton,\
        seen_at_ms) VALUES(1,$1) ON CONFLICT(singleton) DO UPDATE SET \
        seen_at_ms=GREATEST(review_worker_health.seen_at_ms,\
        EXCLUDED.seen_at_ms)",
    )
    .bind(now)
    .execute(&store.pool)
    .await?;
    Ok(())
}
pub(in crate::store) async fn review_worker_seen(
    store: &PgStore,
) -> anyhow::Result<Option<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT seen_at_ms FROM review_worker_health WHERE singleton=1",
    )
    .fetch_optional(&store.pool)
    .await?)
}
