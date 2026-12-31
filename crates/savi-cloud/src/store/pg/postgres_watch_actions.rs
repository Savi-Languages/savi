use super::*;

pub(in crate::store) async fn watch_review_action_with_history(
    store: &PgStore,
    user: &str,
    action: crate::watch_review::WatchAction,
    daily_limit: usize,
    history: Option<crate::watch_review::HistoryPrompt>,
) -> anyhow::Result<Option<crate::watch_review::WatchItem>> {
    let mut tx = store.pool.begin().await?;
    // Serialize admission and grading across cloud instances, not just
    // processes.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 42))")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    // A queued grade can race a Known mark on a different cue. Fetch
    // matching words for grades, and today's receipts only for admission.
    let admission = matches!(
        action.action.as_str(),
        "admit"
            | "episode_good"
            | "episode_again"
            | "episode_hard"
            | "episode_easy"
    );
    let day = action.at_ms.div_euclid(86_400_000) * 86_400_000;
    let rows = sqlx::query(
        "SELECT payload,due_at_ms,dismissed FROM watch_review w WHERE \
            user_id=$1 AND (id=$2 OR ($3 AND \
            (lower(regexp_replace(\
            public.review_index_json(payload)->>'focus',\
            '[[:space:]]','','g'))=(SELECT \
            lower(regexp_replace(\
            public.review_index_json(payload)->>'focus',\
            '[[:space:]]','','g')) FROM watch_review WHERE user_id=$1 \
            AND id=$2 AND btrim(public.review_index_json(payload) \
            ->>'focus') <> '') OR id IN (SELECT item_id FROM \
            watch_review_actions WHERE $5 AND user_id=$1 AND \
            (payload::jsonb->>'atMs')::bigint >= $4 AND \
            (payload::jsonb->>'atMs')::bigint < $4+86400000 AND \
            payload::jsonb->>'action' IN ('admit','episode_good',\
            'episode_again','episode_hard','episode_easy')))))",
    )
    .bind(user)
    .bind(&action.item_id)
    .bind(admission || crate::watch_review::is_grade(&action.action))
    .bind(day)
    .bind(admission)
    .fetch_all(&mut *tx)
    .await?;
    let mut items: Vec<crate::watch_review::WatchItem> = rows
        .iter()
        .map(|r| -> anyhow::Result<_> {
            let mut i = serde_json::from_str::<crate::watch_review::WatchItem>(
                r.get::<&str, _>("payload"),
            )?;
            i.due_at_ms = r.get("due_at_ms");
            i.dismissed = r.get("dismissed");
            Ok(i)
        })
        .collect::<anyhow::Result<_>>()?;
    let raw: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM watch_review_actions WHERE user_id=$1 AND \
             (item_id=ANY($2) OR id=$3) ORDER BY seq",
    )
    .bind(user)
    .bind(items.iter().map(|i| i.id.clone()).collect::<Vec<_>>())
    .bind(action.id.to_string())
    .fetch_all(&mut *tx)
    .await?;
    let actions = raw
        .iter()
        .map(|r| serde_json::from_str::<crate::watch_review::WatchAction>(r))
        .collect::<Result<Vec<_>, _>>()?;
    crate::watch_review::fold_actions(&mut items, &actions);
    let Some(index) = items.iter().position(|i| i.id == action.item_id) else {
        return Ok(None);
    };
    if crate::watch_review::action_already_applied(
        &items[index],
        &items,
        &actions,
        &action,
    )
    .map_err(anyhow::Error::msg)?
    {
        if action.action == "undo_known"
            && source_retired(&mut tx, user, &items[index]).await?
        {
            crate::watch_review::hide_retired_source(&mut items[index]);
        }
        return Ok(Some(items[index].clone()));
    }
    let hidden = source_retired(&mut tx, user, &items[index]).await?;
    anyhow::ensure!(
        !hidden
            || matches!(
                action.action.as_str(),
                "dismiss" | "already_known" | "undo_known" | "remove_bookmark"
            ),
        "The source transcript changed; sync reviews before continuing"
    );
    // Ignore retired schedules only for the duplicate practice check.
    // The daily limit and explicit Known decisions still apply.
    if action.action == "admit" {
        let ids: Vec<_> = items
            .iter()
            .filter(|i| {
                i.id != action.item_id
                    && !i.dismissed
                    && i.state == "scheduled"
                    && i.lang == items[index].lang
                    && i.learning_kind == items[index].learning_kind
                    && i.meaning.trim() == items[index].meaning.trim()
            })
            .map(|i| i.id.clone())
            .collect();
        if !ids.is_empty() {
            let retired = retired_ids(&mut tx, user, Some(&ids)).await?;
            for other in &mut items {
                if retired.contains(&other.id) {
                    other.dismissed = true;
                }
            }
        }
    }
    crate::watch_review::check_admission(
        &items,
        &actions,
        &action,
        daily_limit,
    )
    .map_err(anyhow::Error::msg)?;
    crate::watch_review::apply_action(&mut items[index], &action)
        .map_err(anyhow::Error::msg)?;
    sqlx::query(
        "INSERT INTO watch_review_actions(user_id,id,item_id,payload) \
             VALUES($1,$2,$3,$4)",
    )
    .bind(user)
    .bind(action.id.to_string())
    .bind(&action.item_id)
    .bind(serde_json::to_string(&action)?)
    .execute(&mut *tx)
    .await?;
    if let Some(check) =
        history.and_then(|p| p.accepted(&items[index], &action))
    {
        sqlx::query(
            "INSERT INTO word_history_checks
                (user_id,action_id,lang,term,direction,rating,at_ms)
             SELECT $1,$2,$3,$4,$5,$6,$7
             WHERE NOT EXISTS (SELECT 1 FROM word_history_clears
                 WHERE user_id=$1 AND lang=$3 AND term=$4
                   AND through_ms >= $7)",
        )
        .bind(user)
        .bind(check.id)
        .bind(&items[index].lang)
        .bind(items[index].focus.trim())
        .bind(check.direction)
        .bind(check.rating)
        .bind(check.at)
        .execute(&mut *tx)
        .await?;
    }
    if let Some(event) =
        crate::watch_review::word_action(&items[index], &action)
    {
        sqlx::query(
            "INSERT INTO learning_actions(id,user_id,kind,\
            lang,lemma,pos,source,interval_days,occurred_at_ms,\
                created_at_ms) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) \
                    ON CONFLICT(id) DO NOTHING",
        )
        .bind(&event.id)
        .bind(user)
        .bind(event.kind.as_str())
        .bind(&event.lang)
        .bind(&event.lemma)
        .bind(&event.pos)
        .bind(&event.source)
        .bind(event.interval_days)
        .bind(event.occurred_at_ms)
        .bind(event.created_at_ms)
        .execute(&mut *tx)
        .await?;
    }
    if crate::watch_review::records_knowledge(&items[index], &action) {
        {
            let mut k = crate::review_pipeline::confirmed_item(&items[index]);
            if action.action == "learn" {
                k.source = "learning".into();
            }
            if action.action == "undo_known" {
                k.source = "undone".into();
            }
            sqlx::query(
                "INSERT INTO \
                 review_knowledge_revision(user_id,revision) \
                 VALUES($1,1) ON CONFLICT(user_id) DO UPDATE SET \
                 revision=review_knowledge_revision.revision+1",
            )
            .bind(user)
            .execute(&mut *tx)
            .await?;
            sqlx::query(
                "INSERT INTO \
                 review_vocabulary(user_id,id,forms,payload) \
                 VALUES($1,$2,$3,$4) ON CONFLICT(user_id,id) DO UPDATE \
                 SET forms=EXCLUDED.forms,payload=EXCLUDED.payload",
            )
            .bind(user)
            .bind(&k.id)
            .bind(&k.forms)
            .bind(serde_json::to_string(&k)?)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await?;
    if hidden && action.action == "undo_known" {
        crate::watch_review::hide_retired_source(&mut items[index]);
    }
    Ok(Some(items[index].clone()))
}

pub(in crate::store) async fn target_profile_get(
    store: &PgStore,
    key: &str,
) -> anyhow::Result<Option<String>> {
    Ok(sqlx::query_scalar(
        "SELECT payload::text FROM episode_profiles \
         WHERE profile_key=$1",
    )
    .bind(key)
    .persistent(false)
    .fetch_optional(&store.pool)
    .await?)
}
pub(in crate::store) async fn target_profile_put(
    store: &PgStore,
    key: &str,
    payload: &str,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO episode_profiles(profile_key,payload) \
         VALUES($1,$2::jsonb) ON CONFLICT(profile_key) DO UPDATE SET \
         payload=EXCLUDED.payload",
    )
    .bind(key)
    .bind(payload)
    .persistent(false)
    .execute(&store.pool)
    .await?;
    Ok(())
}
pub(in crate::store) async fn target_season_profiles(
    store: &PgStore,
    prefix: &str,
) -> anyhow::Result<Vec<(String, String)>> {
    Ok(sqlx::query_as(
        "SELECT profile_key, payload::text FROM \
         episode_profiles WHERE starts_with(profile_key, $1) ORDER BY \
         profile_key LIMIT 1000",
    )
    .bind(prefix)
    .persistent(false)
    .fetch_all(&store.pool)
    .await?)
}
pub(in crate::store) async fn target_feedback(
    store: &PgStore,
    user: &str,
    lang: &str,
    tmdb: i64,
) -> anyhow::Result<Vec<LearningAction>> {
    let rows = sqlx::query(
        "SELECT id, kind, lang, lemma, pos, source, \
         interval_days, occurred_at_ms, created_at_ms FROM \
         learning_actions WHERE user_id = $1 AND source LIKE $2 \
         AND kind = 'target_dismissed_not_this' ORDER BY \
         occurred_at_ms, id",
    )
    .bind(user)
    .bind(format!("episode:{tmdb}:S%"))
    .persistent(false)
    .fetch_all(&store.pool)
    .await?;
    // Match older and offline actions that carry regional track tags.
    let base = crate::routes::base_lang(lang);
    Ok(rows
        .iter()
        .map(row_to_action)
        .filter(|action| crate::routes::base_lang(&action.lang) == base)
        .collect())
}
pub(in crate::store) async fn target_pick_get(
    store: &PgStore,
    user: &str,
    key: &str,
) -> anyhow::Result<Option<String>> {
    Ok(sqlx::query_scalar(
        "SELECT payload::text FROM episode_targets \
         WHERE user_id=$1 AND episode_key=$2",
    )
    .bind(user)
    .bind(key)
    .persistent(false)
    .fetch_optional(&store.pool)
    .await?)
}
pub(in crate::store) async fn target_pick_put(
    store: &PgStore,
    user: &str,
    key: &str,
    payload: &str,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO \
         episode_targets(user_id,episode_key,payload) \
         VALUES($1,$2,$3::jsonb) ON CONFLICT(user_id,episode_key) DO \
         UPDATE SET payload=EXCLUDED.payload",
    )
    .bind(user)
    .bind(key)
    .bind(payload)
    .persistent(false)
    .execute(&store.pool)
    .await?;
    Ok(())
}
