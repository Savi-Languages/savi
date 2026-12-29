use super::*;

pub(in crate::store) async fn review_all_knowledge(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>> {
    let forms: &[String] = &[];
    let mut tx = store.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM review_vocabulary WHERE user_id=$1 AND \
         (cardinality($2::text[])=0 OR forms && $2)",
    )
    .bind(user)
    .bind(forms)
    .fetch_all(&mut *tx)
    .await?;
    let mut records: Vec<crate::review_pipeline::Knowledge> = rows
        .iter()
        .map(|r| serde_json::from_str(r))
        .collect::<Result<_, _>>()?;
    records.extend(word_knowledge(&mut tx, user, forms).await?);
    tx.commit().await?;
    Ok(records)
}
pub(in crate::store) async fn review_knowledge(
    store: &PgStore,
    user: &str,
    forms: &[String],
) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>> {
    if forms.is_empty() {
        return Ok(vec![]);
    }
    let mut tx = store.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM review_vocabulary WHERE user_id=$1 AND \
         (cardinality($2::text[])=0 OR forms && $2)",
    )
    .bind(user)
    .bind(forms)
    .fetch_all(&mut *tx)
    .await?;
    let mut records: Vec<crate::review_pipeline::Knowledge> = rows
        .iter()
        .map(|r| serde_json::from_str(r))
        .collect::<Result<_, _>>()?;
    records.extend(word_knowledge(&mut tx, user, forms).await?);
    tx.commit().await?;
    Ok(records)
}
pub(in crate::store) async fn review_import(
    store: &PgStore,
    user: &str,
    records: Vec<crate::review_pipeline::Knowledge>,
) -> anyhow::Result<bool> {
    let mut tx = store.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,42))")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    let added = sqlx::query(
        "INSERT INTO \
         review_baseline_imports(user_id,imported_at) VALUES($1,$2) ON \
         CONFLICT DO NOTHING",
    )
    .bind(user)
    .bind(savi_core::event::now_ms())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if added == 0 {
        return Ok(false);
    }
    sqlx::query(
        "INSERT INTO settings(user_id,key,value,value_type,\
        version,updated_at_ms) VALUES($1,'saviVocabularyBootstrapped',\
        'true','bool',1,$2) ON CONFLICT(user_id,key) DO UPDATE SET \
        value='true',value_type='bool',version=settings.version+1,\
        updated_at_ms=EXCLUDED.updated_at_ms",
    )
    .bind(user)
    .bind(savi_core::event::now_ms())
    .execute(&mut *tx)
    .await?;
    // One bounded import request, one database round trip for all
    // records.
    sqlx::query(
        "INSERT INTO \
         review_vocabulary(user_id,id,forms,payload) SELECT \
         $1,record->>'id',ARRAY(SELECT \
         jsonb_array_elements_text(record->'forms')),record::text FROM \
         jsonb_array_elements($2::jsonb) AS record ON CONFLICT DO \
         NOTHING",
    )
    .bind(user)
    .bind(serde_json::to_string(&records)?)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO \
         review_knowledge_revision(user_id,revision) VALUES($1,1) ON \
         CONFLICT(user_id) DO UPDATE SET \
         revision=review_knowledge_revision.revision+1",
    )
    .bind(user)
    .execute(&mut *tx)
    .await?;
    // Fence in-flight workers as well as previously prepared
    // interpretations.
    sqlx::query(
        "UPDATE review_analysis_jobs SET \
        payload=(payload::jsonb - 'analysis' - 'providerRun')::text,\
            status='queued',lease='',attempts=0,available_at=0 WHERE \
                user_id=$1 AND status NOT IN ('staged',\
                    'superseded')",
    )
    .bind(user)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}
pub(in crate::store) async fn review_publish(
    store: &PgStore,
    user: &str,
    id: &str,
    now: i64,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    let mut tx = store.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,42))")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    let enabled: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM settings \
         WHERE user_id=$1 AND key IN \
         ('saviBackgroundReview','saviSavePausedHovers') AND \
         value_type='bool' AND value='true'",
    )
    .bind(user)
    .fetch_one(&mut *tx)
    .await?;
    if enabled != 2 {
        return Ok(vec![]);
    }
    let Some(row) = sqlx::query(
        "SELECT * FROM review_analysis_jobs WHERE user_id=$1 AND id=$2 \
             FOR UPDATE",
    )
    .bind(user)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(vec![]);
    };
    let j = review_job_row(&row)?;
    if !j.interested
        || matches!(j.status.as_str(), "staged" | "superseded" | "paused")
    {
        return Ok(vec![]);
    }
    let Some(a) = &j.analysis else {
        return Ok(vec![]);
    };
    let forms: Vec<String> = a
        .targets
        .iter()
        .flat_map(|t| t.point.forms.clone())
        .collect();
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM review_vocabulary WHERE user_id=$1 AND forms \
         && $2",
    )
    .bind(user)
    .bind(&forms)
    .fetch_all(&mut *tx)
    .await?;
    let mut known: Vec<crate::review_pipeline::Knowledge> = rows
        .iter()
        .map(|r| serde_json::from_str(r))
        .collect::<Result<_, _>>()?;
    if !forms.is_empty() {
        known.extend(word_knowledge(&mut tx, user, &forms).await?);
    }
    let setting_rows = sqlx::query(
        "SELECT key,value::text FROM settings \
         WHERE user_id=$1 AND key IN \
         ('saviAutoAdmit','saviDailyAdmissions')",
    )
    .bind(user)
    .fetch_all(&mut *tx)
    .await?;
    let auto = setting_rows.iter().any(|r| {
        r.get::<&str, _>("key") == "saviAutoAdmit"
            && r.get::<&str, _>("value") == "true"
    });
    let limit = setting_rows
        .iter()
        .find(|r| r.get::<&str, _>("key") == "saviDailyAdmissions")
        .and_then(|r| r.get::<&str, _>("value").parse::<usize>().ok())
        .unwrap_or(3)
        .min(20);
    let point_ids: Vec<_> = a
        .targets
        .iter()
        .map(|t| crate::watch_shelf::db_label(&t.point.id))
        .collect();
    let focuses: Vec<_> = a
        .targets
        .iter()
        .map(|t| crate::watch_shelf::db_label(&t.point.term))
        .collect();
    let day = now.div_euclid(86400000) * 86400000;
    let raw: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM watch_review WHERE \
             user_id=$1 AND \
             (public.review_index_json(payload)->'learningPoint'\
             ->>'id'=ANY($2) OR \
             public.review_index_json(payload)->>'focus'=ANY($3) \
             OR id IN (SELECT item_id \
             FROM watch_review_actions WHERE user_id=$1 AND \
             payload::jsonb->>'action'='admit' AND \
             (payload::jsonb->>'atMs')::bigint >=$4 AND \
             (payload::jsonb->>'atMs')::bigint <$4+86400000))",
    )
    .bind(user)
    .bind(&point_ids)
    .bind(&focuses)
    .bind(day)
    .fetch_all(&mut *tx)
    .await?;
    let mut all: Vec<crate::watch_review::WatchItem> = raw
        .iter()
        .map(|v| serde_json::from_str(v))
        .collect::<Result<_, _>>()?;
    let item_ids: Vec<_> = all.iter().map(|i| i.id.clone()).collect();
    let raw: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM watch_review_actions WHERE user_id=$1 AND \
             item_id=ANY($2) ORDER BY seq",
    )
    .bind(user)
    .bind(&item_ids)
    .fetch_all(&mut *tx)
    .await?;
    let mut actions: Vec<crate::watch_review::WatchAction> = raw
        .iter()
        .map(|v| serde_json::from_str(v))
        .collect::<Result<_, _>>()?;
    crate::watch_review::fold_actions(&mut all, &actions);

    let mut ids = vec![];
    let mut waiting = false;
    for t in &a.targets {
        if crate::review_pipeline::covered_target(t, &known)
            || (t.familiarity
                == crate::review_pipeline::Familiarity::LikelyFamiliar
                && !crate::review_pipeline::is_learning(&t.point, &known))
        {
            continue;
        }
        let mut item = all
            .iter()
            .filter(|item| {
                item.learning_kind == "vocabulary"
                    && item
                        .learning_point
                        .as_ref()
                        .is_some_and(|p| p.id == t.point.id)
            })
            .min_by_key(|item| item.created_at_ms)
            .cloned()
            .unwrap_or_else(|| crate::review_pipeline::item_for(&j, t, now));
        if source_retired(&mut tx, user, &item).await? {
            crate::review_pipeline::content::refresh_source(&mut item, &j);
            // Merge into the stored text, preserving unknown fields,
            // escaped NULs and the original pre-grading schedule.
            let raw: Option<String> = sqlx::query_scalar(
                "SELECT payload FROM watch_review WHERE \
                 user_id=$1 AND id=$2 FOR UPDATE",
            )
            .bind(user)
            .bind(&item.id)
            .fetch_optional(&mut *tx)
            .await?;
            if let Some(raw) = raw {
                use crate::review_pipeline::content::source_patch;
                let mut stored: serde_json::Value = serde_json::from_str(&raw)?;
                let patch = source_patch(&j);
                let fields = stored.as_object_mut().ok_or_else(|| {
                    anyhow::anyhow!("invalid stored review item")
                })?;
                for (key, value) in patch.as_object().unwrap() {
                    fields.insert(key.clone(), value.clone());
                }
                sqlx::query(
                    "UPDATE watch_review SET payload=$3,shelf=NULL \
                     WHERE user_id=$1 AND id=$2",
                )
                .bind(user)
                .bind(&item.id)
                .bind(stored.to_string())
                .execute(&mut *tx)
                .await?;
            }
        }
        sqlx::query(
            "INSERT INTO \
             watch_review(user_id,id,payload,due_at_ms,dismissed) \
             VALUES($1,$2,$3,$4,false) ON CONFLICT DO NOTHING",
        )
        .bind(user)
        .bind(&item.id)
        .bind(serde_json::to_string(&item)?)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        let index =
            if let Some(index) = all.iter().position(|i| i.id == item.id) {
                index
            } else {
                all.push(item.clone());
                all.len() - 1
            };
        if auto
            && t.familiarity
                == crate::review_pipeline::Familiarity::LikelyUnfamiliar
        {
            if let Some(action) = crate::review_pipeline::admission(
                &all[index],
                &all,
                &actions,
                limit,
                now,
            ) {
                crate::watch_review::apply_action(&mut all[index], &action)
                    .map_err(anyhow::Error::msg)?;
                sqlx::query(
                    "INSERT INTO \
                     watch_review_actions(user_id,id,item_id,payload) \
                     VALUES($1,$2,$3,$4)",
                )
                .bind(user)
                .bind(action.id.to_string())
                .bind(&action.item_id)
                .bind(serde_json::to_string(&action)?)
                .execute(&mut *tx)
                .await?;
                actions.push(action);
            }
        }
        waiting |= auto
            && t.familiarity
                == crate::review_pipeline::Familiarity::LikelyUnfamiliar
            && all[index].state == "candidate"
            && !all[index].dismissed
            && all[index].feedback.is_none();
        ids.push(item.id);
    }
    sqlx::query(
        "UPDATE review_analysis_jobs SET \
         status=$3,available_at=$4,attempts=0 WHERE user_id=$1 AND \
         id=$2",
    )
    .bind(user)
    .bind(id)
    .bind(if waiting { "ready" } else { "complete" })
    .bind(if waiting {
        (now.div_euclid(86400000) + 1) * 86400000
    } else {
        now
    })
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(all.into_iter().filter(|i| ids.contains(&i.id)).collect())
}
