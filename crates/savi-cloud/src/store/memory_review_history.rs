use super::*;

pub(super) async fn review_reconcile(
    store: &InMemoryStore,
    job: &crate::review_pipeline::Job,
) -> anyhow::Result<()> {
    let mut i = store.inner.lock().unwrap();
    let Some(current) = i.review_jobs.get(&(job.user.clone(), job.id.clone()))
    else {
        return Ok(());
    };
    if current.lease != job.lease || current.status != "ready" {
        return Ok(());
    }
    let Some(a) = current.analysis.clone() else {
        return Ok(());
    };

    for t in &a.targets {
        if let Some(k) = t.covered_by.as_ref().and_then(|id| {
            i.review_knowledge.get_mut(&(job.user.clone(), id.clone()))
        }) {
            if matches!(
                k.source.as_str(),
                "confirmed" | "established_prior_study"
            ) && !k.points.contains(&t.point.id)
            {
                k.points.push(t.point.id.clone());
            }
        }
    }
    for ((u, _), item) in i
        .watch_review
        .iter_mut()
        .filter(|((u, _), _)| u == &job.user)
    {
        let _ = u;
        if let Some(point) = crate::review_pipeline::legacy_point(item, job, &a)
        {
            item.learning_point = Some(point);
        }
    }
    Ok(())
}
pub(super) async fn review_provider_run(
    store: &InMemoryStore,
    job: &crate::review_pipeline::Job,
    run: crate::review_pipeline::brainbase::Run,
) -> anyhow::Result<bool> {
    let mut i = store.inner.lock().unwrap();
    let spent = i
        .review_jobs
        .values()
        .filter(|j| {
            j.user == job.user
                && j.provider_run.as_ref().is_some_and(|r| {
                    r.started_at_ms >= run.started_at_ms - 3600000
                })
        })
        .count();
    let Some(j) = i.review_jobs.get_mut(&(job.user.clone(), job.id.clone()))
    else {
        return Ok(false);
    };
    if j.lease != job.lease
        || j.status != "running"
        || (run.thread_id.is_none() && j.provider_run.is_some())
        || (j.provider_run.is_none() && spent >= 10)
    {
        return Ok(false);
    }
    j.provider_run = Some(run);
    Ok(true)
}
pub(super) async fn review_retry_failed(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<u64> {
    let mut i = store.inner.lock().unwrap();
    let mut count = 0;
    for j in i.review_jobs.values_mut().filter(|j| {
        j.user == user && matches!(j.status.as_str(), "failed" | "deferred")
    }) {
        j.status = "queued".into();
        j.error = None;
        j.attempts = 0;
        j.available_at = 0;
        j.lease.clear();
        count += 1;
    }
    for ((u, _), (_, available, blocked)) in i
        .reading_prepared
        .iter_mut()
        .filter(|((u, _), _)| u == user)
    {
        let _ = u;
        if *blocked {
            *blocked = false;
            *available = 0;
            count += 1;
        }
    }
    Ok(count)
}
pub(super) async fn review_retry(
    store: &InMemoryStore,
    user: &str,
    id: &str,
) -> anyhow::Result<bool> {
    let mut inner = store.inner.lock().unwrap();
    let Some(j) = inner.review_jobs.get_mut(&(user.into(), id.into())) else {
        return Ok(false);
    };
    if !matches!(j.status.as_str(), "failed" | "retry") {
        return Ok(false);
    };
    j.status = "queued".into();
    j.attempts = 0;
    j.available_at = 0;
    j.lease.clear();
    j.error = None;
    Ok(true)
}
pub(super) async fn review_ingest_reading(
    store: &InMemoryStore,
    now: i64,
) -> anyhow::Result<bool> {
    use crate::review_pipeline::ingestion;
    let mut i = store.inner.lock().unwrap();
    let Some(((user, id), record)) = i
        .reading
        .iter()
        .find(|((u, id), r)| {
            let (offset, available, _) = i
                .reading_prepared
                .get(&(u.clone(), id.clone()))
                .copied()
                .unwrap_or_default();
            r.document.lang == "ja"
                && offset < r.document.sentences.len()
                && available <= now
                && i.settings
                    .get(&(u.clone(), "saviBackgroundReview".into()))
                    .is_some_and(|v| v.value == "true")
        })
        .map(|(k, r)| (k.clone(), r.clone()))
    else {
        return Ok(false);
    };
    let offset = i
        .reading_prepared
        .get(&(user.clone(), id.clone()))
        .map_or(0, |v| v.0);
    let end = (offset + ingestion::BATCH).min(record.document.sentences.len());
    let jobs = ingestion::jobs(
        &user,
        &id,
        &record.document.title,
        &record.document.author,
        offset,
        &record.document.sentences[offset.saturating_sub(3)..end],
    );
    let additional = jobs
        .iter()
        .filter(|j| !i.review_jobs.contains_key(&(user.clone(), j.id.clone())))
        .count();
    if i.review_jobs
        .iter()
        .filter(|((u, _), j)| {
            u == &user
                && matches!(
                    j.status.as_str(),
                    "queued" | "retry" | "running" | "staged"
                )
        })
        .count()
        + additional
        > 10000
    {
        i.reading_prepared
            .insert((user, id), (offset, now + 3600000, true));
        return Ok(false);
    }
    for j in jobs {
        i.review_jobs
            .entry((user.clone(), j.id.clone()))
            .or_insert(j);
    }
    i.reading_prepared.insert((user, id), (end, 0, false));
    Ok(true)
}
pub(super) async fn review_profile(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<serde_json::Value> {
    let i = store.inner.lock().unwrap();
    let mut records: Vec<_> = i
        .review_knowledge
        .iter()
        .filter(|((u, _), _)| u == user)
        .map(|(_, k)| k)
        .collect();
    records.sort_by_key(|k| (k.source != "confirmed", &k.id));
    Ok(serde_json::json!({"recordCount":records.len(),
        "sample":records.iter().take(64)
        .map(|k|serde_json::json!({"id":k.id,"forms":k.forms.iter().take(3)
        .collect::<Vec<_>>(),"source":k.source,"meaning":k.meaning.chars()
        .take(128).collect::<String>()})).collect::<Vec<_>>() }))
}
pub(super) async fn review_view_revision(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<String> {
    let i = store.inner.lock().unwrap();
    let mut rows: Vec<_> = i
        .watch_review
        .iter()
        .filter(|((u, _), _)| u == user)
        .collect();
    rows.sort_by_key(|(key, _)| *key);
    let mut manifests: Vec<_> = i
        .review_content
        .iter()
        .filter(|((u, _), _)| u == user)
        .collect();
    manifests.sort_by_key(|(key, _)| *key);
    let mut context: Vec<_> = i
        .watch_context
        .iter()
        .filter(|((u, k), _)| u == user && k.starts_with("decision:"))
        .collect();
    context.sort_by_key(|(key, _)| *key);
    let mut knowledge: Vec<_> = i
        .review_knowledge
        .iter()
        .filter(|((u, _), _)| u == user)
        .collect();
    knowledge.sort_by_key(|(key, _)| *key);
    Ok(crate::review_pipeline::hash(&serde_json::to_string(&(
        rows,
        i.watch_actions.get(user),
        manifests,
        context,
        knowledge,
    ))?))
}
pub(super) async fn review_revision(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<i64> {
    store
        .revision_reads
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    Ok(*store
        .inner
        .lock()
        .unwrap()
        .review_revisions
        .get(user)
        .unwrap_or(&0))
}
pub(super) async fn review_progress(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<Vec<serde_json::Value>> {
    let i = store.inner.lock().unwrap();
    let mut counts =
        std::collections::BTreeMap::<(String, String), (i64, i64)>::new();
    for j in i.review_jobs.values().filter(|j| j.user == user) {
        let entry = counts
            .entry((
                crate::review_pipeline::ingestion::episode_group(
                    &j.line.episode_id,
                ),
                if j.status == "retry"
                    && j.error.as_deref() == Some("analysis_daily_budget")
                {
                    "budget_wait".into()
                } else {
                    j.status.clone()
                },
            ))
            .or_default();
        entry.0 += 1;
        if entry.1 == 0 || j.available_at < entry.1 {
            entry.1 = j.available_at;
        }
    }
    Ok(counts
        .into_iter()
        .map(|((episode, status), (count, next))| {
            serde_json::json!({"episodeId":episode,
        "status":status,
        "count":count,
    "nextAttemptAtMs":next})
        })
        .collect())
}
