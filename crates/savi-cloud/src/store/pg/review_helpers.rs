use super::{HashSet, PgRow, Row};

/// Return only affected item IDs; never transfer retired
/// transcript/analysis blobs.
pub(super) async fn retired_ids(
    conn: &mut sqlx::PgConnection,
    user: &str,
    ids: Option<&[String]>,
) -> anyhow::Result<HashSet<String>> {
    let match_cue = "replace(j.payload::jsonb->'line'->>'episodeId',':',\
        '_')=replace(public.review_job_label(w.cue->>'episodeId'),':','_') \
        AND j.payload::jsonb->'line'->>'lang'=\
            public.review_job_label(w.cue->>'lang') \
        AND j.payload::jsonb->'line'->>'lineStartMs'=w.cue->>'lineStartMs' \
        AND j.payload::jsonb->'line'->>'lineEndMs'=w.cue->>'lineEndMs' \
        AND md5(j.payload::jsonb->'line'->>'lineText')=\
            md5(public.review_job_label(w.cue->>'lineText')) \
        AND j.payload::jsonb->'line'->>'lineText'=\
            public.review_job_label(w.cue->>'lineText') \
        AND COALESCE(public.review_index_json(j.payload)->'line'\
            ->'context','[]'::jsonb)=\
            COALESCE(w.cue->'context','[]'::jsonb)";
    let query = format!(
        "SELECT w.id FROM (SELECT id,user_id, \
         public.review_index_json(payload) AS cue FROM watch_review \
         WHERE user_id=$1 AND ($2::text[] IS NULL OR id=ANY($2))) w \
         WHERE EXISTS(SELECT 1 FROM review_analysis_jobs j WHERE \
         j.user_id=w.user_id AND j.status='superseded' AND {match_cue}) \
         AND NOT EXISTS(SELECT 1 FROM review_analysis_jobs j WHERE \
         j.user_id=w.user_id AND j.status NOT IN ('staged','superseded') \
         AND {match_cue})"
    );
    Ok(sqlx::query_scalar::<_, String>(&query)
        .bind(user)
        .bind(ids)
        .fetch_all(conn)
        .await?
        .into_iter()
        .collect())
}
pub(super) async fn source_retired(
    conn: &mut sqlx::PgConnection,
    user: &str,
    item: &crate::watch_review::WatchItem,
) -> anyhow::Result<bool> {
    // A job stored as jsonb cannot contain a NUL in its cue.
    if item.lang.contains('\0')
        || item.episode_id.contains('\0')
        || item.line_text.contains('\0')
        || item.context.iter().any(|s| s.contains('\0'))
    {
        return Ok(false);
    }
    let cue = serde_json::json!({
        "lang":item.lang,
        "episodeId":item.episode_id.replace(':',"_"),
        "lineStartMs":item.line_start_ms,
        "lineEndMs":item.line_end_ms,
        "lineText":item.line_text,
        "context":item.context
    });
    let value: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM \
        review_analysis_jobs j WHERE user_id=$1 AND status='superseded' \
        AND replace(payload::jsonb->'line'->>'episodeId',':',\
        '_')=$2::jsonb->>'episodeId' AND \
        payload::jsonb->'line'->>'lineStartMs'=$2::jsonb->>'lineStartMs' \
        AND \
        md5(payload::jsonb->'line'->>'lineText')=md5($2::jsonb->>'lineText'\
        ) AND payload::jsonb->'line'->>'lineText'=$2::jsonb->>'lineText' \
        AND payload::jsonb->'line'->>'lang'=$2::jsonb->>'lang' AND \
        payload::jsonb->'line'->>'lineEndMs'=$2::jsonb->>'lineEndMs' AND \
        COALESCE(payload::jsonb->'line'->'context',\
        '[]'::jsonb)=$2::jsonb->'context') AND NOT EXISTS(SELECT 1 FROM \
        review_analysis_jobs j WHERE user_id=$1 AND status NOT IN \
        ('staged','superseded') AND \
        replace(payload::jsonb->'line'->>'episodeId',':',\
        '_')=$2::jsonb->>'episodeId' AND \
        payload::jsonb->'line'->>'lineStartMs'=$2::jsonb->>'lineStartMs' \
        AND \
        md5(payload::jsonb->'line'->>'lineText')=md5($2::jsonb->>'lineText'\
        ) AND payload::jsonb->'line'->>'lineText'=$2::jsonb->>'lineText' \
        AND payload::jsonb->'line'->>'lang'=$2::jsonb->>'lang' AND \
        payload::jsonb->'line'->>'lineEndMs'=$2::jsonb->>'lineEndMs' AND \
        COALESCE(payload::jsonb->'line'->'context',\
        '[]'::jsonb)=$2::jsonb->'context')",
    )
    .bind(user)
    .bind(cue.to_string())
    .fetch_one(conn)
    .await?;
    Ok(value)
}
pub(super) async fn word_knowledge(
    conn: &mut sqlx::PgConnection,
    user: &str,
    forms: &[String],
) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>> {
    let rows = sqlx::query(
        "SELECT DISTINCT ON (lemma) \
         id,lemma,kind,source,occurred_at_ms FROM learning_actions WHERE \
         user_id=$1 AND lang='ja' AND kind IN \
         ('marked_known','target_dismissed_known','mined','flagged') AND \
         (cardinality($2::text[])=0 OR lemma=ANY($2)) ORDER BY \
         lemma,occurred_at_ms DESC,id DESC",
    )
    .bind(user)
    .bind(forms)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .iter()
        .filter_map(|r| {
            crate::review_pipeline::word_evidence(
                r.get("id"),
                r.get("lemma"),
                r.get("kind"),
                r.get("source"),
                r.get("occurred_at_ms"),
            )
        })
        .collect())
}

pub(super) async fn cue_job(
    conn: &mut sqlx::PgConnection,
    user: &str,
    cue: &crate::review_pipeline::Job,
) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
    sqlx::query(
        "SELECT j.* FROM review_analysis_jobs j WHERE user_id=$1 \
         AND replace(payload::jsonb->'line'->>'episodeId',':','_')=$2 AND \
         payload::jsonb->'line'->>'lineStartMs'=$3 AND \
         md5(payload::jsonb->'line'->>'lineText')=md5($4) AND \
         payload::jsonb->'line'->>'lineText'=$4 AND \
         payload::jsonb->'line'->>'lang'=$5 AND status<>'staged' ORDER BY \
         (status='superseded'), NOT EXISTS(SELECT 1 FROM \
         review_content_manifests m WHERE m.user_id=j.user_id AND \
         m.payload::jsonb->'analysisIds' ? j.id), (id<>$6), id LIMIT 1",
    )
    .bind(user)
    .bind(cue.line.episode_id.replace(':', "_"))
    .bind(cue.line.line_start_ms.to_string())
    .bind(&cue.line.line_text)
    .bind(&cue.line.lang)
    .bind(&cue.id)
    .fetch_optional(conn)
    .await?
    .as_ref()
    .map(review_job_row)
    .transpose()
}

pub(super) fn review_job_row(
    row: &PgRow,
) -> anyhow::Result<crate::review_pipeline::Job> {
    let mut j: crate::review_pipeline::Job =
        serde_json::from_str(row.get::<&str, _>("payload"))?;
    j.status = row.get("status");
    j.interested = row.get("interested");
    j.lease = row.get("lease");
    j.attempts = row.get("attempts");
    j.available_at = row.get("available_at");
    Ok(j)
}

pub(super) async fn reconcile_ready(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    job: &crate::review_pipeline::Job,
) -> anyhow::Result<()> {
    let Some(row) = sqlx::query(
        "SELECT * FROM review_analysis_jobs \
         WHERE user_id=$1 AND id=$2 AND lease=$3 AND status='ready' \
         FOR UPDATE",
    )
    .bind(&job.user)
    .bind(&job.id)
    .bind(&job.lease)
    .fetch_optional(&mut **tx)
    .await?
    else {
        return Ok(());
    };
    let Some(a) = review_job_row(&row)?.analysis else {
        return Ok(());
    };
    let covered: Vec<_> = a
        .targets
        .iter()
        .filter_map(|t| t.covered_by.clone())
        .collect();
    let raw: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM review_vocabulary \
             WHERE user_id=$1 AND id=ANY($2)",
    )
    .bind(&job.user)
    .bind(&covered)
    .fetch_all(&mut **tx)
    .await?;
    let mut ids = vec![];
    let mut payloads = vec![];
    for text in raw {
        let mut k: crate::review_pipeline::Knowledge =
            serde_json::from_str(&text)?;
        let before = k.points.len();
        if matches!(k.source.as_str(), "confirmed" | "established_prior_study")
        {
            for t in a
                .targets
                .iter()
                .filter(|t| t.covered_by.as_deref() == Some(&k.id))
            {
                if !k.points.contains(&t.point.id) {
                    k.points.push(t.point.id.clone());
                }
            }
        }
        if k.points.len() != before {
            ids.push(k.id.clone());
            payloads.push(serde_json::to_string(&k)?);
        }
    }
    if !ids.is_empty() {
        sqlx::query(
            "UPDATE review_vocabulary v SET payload=u.payload \
             FROM UNNEST($2::text[],$3::text[]) AS u(id,payload) WHERE \
             v.user_id=$1 AND v.id=u.id",
        )
        .bind(&job.user)
        .bind(&ids)
        .bind(&payloads)
        .execute(&mut **tx)
        .await?;
    }
    let raw: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM \
         watch_review WHERE user_id=$1 AND \
         md5(public.review_index_json(payload)->>'lineText')=md5($2) AND \
         public.review_index_json(payload)->>'lineText'=$2",
    )
    .bind(&job.user)
    .bind(crate::watch_shelf::db_label(&job.line.line_text))
    .fetch_all(&mut **tx)
    .await?;
    ids.clear();
    payloads.clear();
    for text in raw {
        let mut item: crate::watch_review::WatchItem =
            serde_json::from_str(&text)?;
        if let Some(point) =
            crate::review_pipeline::legacy_point(&item, job, &a)
        {
            item.learning_point = Some(point);
            ids.push(item.id.clone());
            payloads.push(serde_json::to_string(&item)?);
        }
    }
    if !ids.is_empty() {
        sqlx::query(
            "UPDATE watch_review v SET payload=u.payload FROM \
             UNNEST($2::text[],$3::text[]) AS u(id,payload) WHERE \
             v.user_id=$1 AND v.id=u.id",
        )
        .bind(&job.user)
        .bind(&ids)
        .bind(&payloads)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}
