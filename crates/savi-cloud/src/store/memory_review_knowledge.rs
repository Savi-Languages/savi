use super::*;

pub(super) async fn review_all_knowledge(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>> {
    store
        .vocabulary_snapshot_reads
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    Ok(memory_knowledge(&store.inner.lock().unwrap(), user, &[]))
}
pub(super) async fn review_knowledge(
    store: &InMemoryStore,
    user: &str,
    forms: &[String],
) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>> {
    if forms.is_empty() {
        return Ok(vec![]);
    }
    Ok(memory_knowledge(&store.inner.lock().unwrap(), user, forms))
}
pub(super) async fn review_import(
    store: &InMemoryStore,
    user: &str,
    records: Vec<crate::review_pipeline::Knowledge>,
) -> anyhow::Result<bool> {
    let mut i = store.inner.lock().unwrap();
    if !i.review_bootstrapped.insert(user.into()) {
        return Ok(false);
    }
    i.settings.insert(
        (user.into(), "saviVocabularyBootstrapped".into()),
        Leaf {
            key: "saviVocabularyBootstrapped".into(),
            value: "true".into(),
            value_type: "bool".into(),
            version: 1,
            updated_at_ms: savi_core::event::now_ms(),
        },
    );
    for k in records {
        i.review_knowledge
            .entry((user.into(), k.id.clone()))
            .or_insert(k);
    }
    *i.review_revisions.entry(user.into()).or_default() += 1;
    for j in i.review_jobs.values_mut().filter(|j| {
        j.user == user && !matches!(j.status.as_str(), "staged" | "superseded")
    }) {
        j.analysis = None;
        j.provider_run = None;
        j.status = "queued".into();
        j.lease.clear();
        j.attempts = 0;
        j.available_at = 0;
    }
    Ok(true)
}
pub(super) async fn review_publish(
    store: &InMemoryStore,
    user: &str,
    id: &str,
    now: i64,
) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
    let settings = store.settings(user).await?;
    if !settings
        .get("saviBackgroundReview")
        .is_some_and(|v| v.value == true)
        || !settings
            .get("saviSavePausedHovers")
            .is_some_and(|v| v.value == true)
    {
        return Ok(vec![]);
    }
    let mut i = store.inner.lock().unwrap();
    let key = (user.into(), id.into());
    let Some(j) = i.review_jobs.get(&key).cloned() else {
        return Ok(vec![]);
    };
    if !j.interested
        || matches!(j.status.as_str(), "staged" | "superseded" | "paused")
    {
        return Ok(vec![]);
    }
    let Some(a) = &j.analysis else {
        return Ok(vec![]);
    };
    let known = memory_knowledge(&i, user, &[]);
    let retired = memory_retired(&i, user);
    let mut out = vec![];
    for t in &a.targets {
        if crate::review_pipeline::covered_target(t, &known)
            || (t.familiarity
                == crate::review_pipeline::Familiarity::LikelyFamiliar
                && !crate::review_pipeline::is_learning(&t.point, &known))
        {
            continue;
        }
        let mut item = i
            .watch_review
            .iter()
            .filter(|((u, _), item)| {
                u == user
                    && item.learning_kind == "vocabulary"
                    && item
                        .learning_point
                        .as_ref()
                        .is_some_and(|p| p.id == t.point.id)
            })
            .map(|(_, item)| item)
            .min_by_key(|item| item.created_at_ms)
            .cloned()
            .unwrap_or_else(|| crate::review_pipeline::item_for(&j, t, now));
        if retired
            .contains(&crate::review_pipeline::content::item_source_key(&item))
        {
            crate::review_pipeline::content::refresh_source(&mut item, &j);
            i.watch_review
                .insert((user.into(), item.id.clone()), item.clone());
        }
        let mut saved = i
            .watch_review
            .entry((user.into(), item.id.clone()))
            .or_insert(item)
            .clone();
        let actions = i.watch_actions.get(user).cloned().unwrap_or_default();
        crate::watch_review::fold_actions(
            std::slice::from_mut(&mut saved),
            &actions,
        );
        if t.familiarity
            == crate::review_pipeline::Familiarity::LikelyUnfamiliar
            && settings
                .get("saviAutoAdmit")
                .is_some_and(|v| v.value == true)
        {
            let mut rows = i
                .watch_review
                .iter()
                .filter(|((u, _), _)| u == user)
                .map(|(_, v)| v.clone())
                .collect::<Vec<_>>();
            crate::watch_review::fold_actions(&mut rows, &actions);
            let limit = settings
                .get("saviDailyAdmissions")
                .and_then(|v| v.value.as_u64())
                .unwrap_or(3)
                .min(20) as usize;
            if let Some(action) = crate::review_pipeline::admission(
                &saved, &rows, &actions, limit, now,
            ) {
                crate::watch_review::apply_action(&mut saved, &action)
                    .map_err(anyhow::Error::msg)?;
                i.watch_actions.entry(user.into()).or_default().push(action);
            }
        }
        out.push(saved);
    }
    let waiting = settings
        .get("saviAutoAdmit")
        .is_some_and(|v| v.value == true)
        && out.iter().any(|i| {
            i.state == "candidate"
                && !i.dismissed
                && i.feedback.is_none()
                && a.targets.iter().any(|t| {
                    use crate::review_pipeline::{item_for, Familiarity};
                    t.familiarity == Familiarity::LikelyUnfamiliar
                        && item_for(&j, t, now).id == i.id
                })
        });
    let job = i.review_jobs.get_mut(&key).unwrap();
    job.status = if waiting { "ready" } else { "complete" }.into();
    job.available_at = if waiting {
        (now.div_euclid(86400000) + 1) * 86400000
    } else {
        now
    };
    job.attempts = 0;
    job.error = waiting.then(|| "daily_limit".into());
    Ok(out)
}
