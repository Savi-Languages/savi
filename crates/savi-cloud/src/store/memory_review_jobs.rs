use super::*;

pub(super) async fn review_recent(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<Vec<serde_json::Value>> {
    let i = store.inner.lock().unwrap();
    let mut rows = i
        .review_jobs
        .values()
        .filter(|j| j.user == user)
        .cloned()
        .collect::<Vec<_>>();
    rows.sort_by_key(|j| (!j.interested, j.available_at));
    rows.truncate(100);
    Ok(rows
        .iter()
        .map(crate::review_pipeline::job_status)
        .collect())
}
pub(super) async fn review_cue_job(
    store: &InMemoryStore,
    user: &str,
    cue: &crate::review_pipeline::Job,
) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
    let i = store.inner.lock().unwrap();
    let key = crate::review_pipeline::content::cue_key(cue);
    Ok(i.review_jobs
        .values()
        .filter(|j| {
            j.user == user
                && j.status != "staged"
                && crate::review_pipeline::content::cue_key(j) == key
        })
        .min_by_key(|j| {
            (
                j.status == "superseded",
                !i.review_content.iter().any(|((u, _), m)| {
                    u == user && !m.deleted && m.analysis_ids.contains(&j.id)
                }),
                j.id != cue.id,
                j.id.clone(),
            )
        })
        .cloned())
}
pub(super) async fn review_reserve_analysis(
    store: &InMemoryStore,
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
    let mut i = store.inner.lock().unwrap();
    if !i
        .review_jobs
        .get(&(job.user.clone(), job.id.clone()))
        .is_some_and(|j| {
            j.status == "running"
                && j.lease == job.lease
                && j.available_at > now
        })
    {
        return Ok(false);
    }
    if i.review_analysis_starts
        .iter()
        .any(|(u, l, _)| u == &job.user && l == &job.lease)
    {
        return Ok(true);
    }
    let day = now.div_euclid(86400000);
    i.review_analysis_starts.retain(|(_, _, d)| *d >= day - 30);
    let global = i
        .review_analysis_starts
        .iter()
        .filter(|(_, _, d)| *d == day)
        .count() as i64;
    let account = i
        .review_analysis_starts
        .iter()
        .filter(|(u, _, d)| u == &job.user && *d == day)
        .count() as i64;
    if account >= account_limit || global >= global_limit {
        return Ok(false);
    }
    i.review_analysis_starts
        .push((job.user.clone(), job.lease.clone(), day));
    Ok(true)
}
pub(super) async fn review_enqueue(
    store: &InMemoryStore,
    mut job: crate::review_pipeline::Job,
) -> anyhow::Result<String> {
    let mut i = store.inner.lock().unwrap();
    if job.interested && job.status != "staged" {
        let cue = crate::review_pipeline::content::cue_key(&job);
        let existing = i
            .review_jobs
            .values()
            .filter(|j| {
                j.user == job.user
                    && j.status != "staged"
                    && crate::review_pipeline::content::cue_key(j) == cue
            })
            .min_by_key(|j| {
                (
                    j.status == "superseded",
                    !i.review_content.iter().any(|((u, _), m)| {
                        u == &job.user
                            && !m.deleted
                            && m.analysis_ids.contains(&j.id)
                    }),
                    j.id != job.id,
                    j.id.clone(),
                )
            })
            .cloned();
        if let Some(current) = existing {
            job = current;
            job.interested = true;
        } else if i.review_content.iter().any(|((u, _), m)| {
            u == &job.user
                && m.episode_id == job.line.episode_id.replace(':', "_")
                && m.deleted
        }) {
            job.status = "superseded".into();
            job.error = Some("source_changed".into());
        }
    }
    let accepted_id = job.id.clone();
    let key = (job.user.clone(), job.id.clone());
    if let Some(old) = i.review_jobs.get_mut(&key) {
        old.interested |= job.interested;
        if old.status == "paused"
            || (job.interested
                && (old.status == "staged"
                    || (old.status == "retry"
                        && old.error.as_deref()
                            == Some("analysis_daily_budget"))))
        {
            old.status = "queued".into();
            old.available_at = 0;
            old.attempts = 0;
        }
        return Ok(accepted_id);
    }
    let active = i
        .review_jobs
        .values()
        .filter(|j| {
            j.user == job.user
                && matches!(
                    j.status.as_str(),
                    "queued" | "retry" | "running" | "staged"
                )
        })
        .count();
    anyhow::ensure!(
        active < if job.interested { 10500 } else { 10000 },
        "Analysis queue limit reached"
    );
    if i.review_jobs.keys().filter(|(u, _)| u == &job.user).count() >= 10000 {
        let evict = i
            .review_jobs
            .iter()
            .filter(|((u, _), j)| {
                u == &job.user
                    && matches!(j.status.as_str(), "ready" | "complete")
                    && j.provider_run.is_none()
                    && !i.review_content.iter().any(|((u, _), m)| {
                        u == &job.user && m.analysis_ids.contains(&j.id)
                    })
            })
            .min_by_key(|(_, j)| j.available_at)
            .map(|(key, _)| key.clone());
        if let Some(key) = evict {
            i.review_jobs.remove(&key);
        }
    }
    i.review_jobs.insert(key, job);
    Ok(accepted_id)
}
pub(super) async fn review_job(
    store: &InMemoryStore,
    user: &str,
    id: &str,
) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
    Ok(store
        .inner
        .lock()
        .unwrap()
        .review_jobs
        .get(&(user.into(), id.into()))
        .cloned())
}
pub(super) async fn review_claim(
    store: &InMemoryStore,
    now: i64,
    lease_ms: i64,
    interested_only: bool,
) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
    let mut i = store.inner.lock().unwrap();
    let running = i
        .review_jobs
        .values()
        .filter(|j| j.status == "running" && j.available_at > now)
        .count();
    if running >= if interested_only { 4 } else { 3 } {
        return Ok(None);
    }
    for j in i.review_jobs.values_mut() {
        if j.status == "running" && j.attempts >= 5 && j.available_at <= now {
            j.status = "failed".into();
            j.error = Some("lease_exhausted".into());
        }
    }
    let settings = &i.settings;
    let key = i
        .review_jobs
        .iter()
        .filter(|(_, j)| {
            let on =
                |name: &str| {
                    settings.get(&(j.user.clone(), name.into())).is_some_and(
                        |v| v.value_type == "bool" && v.value == "true",
                    )
                };
            let resume = j.status == "paused"
                && on("saviBackgroundReview")
                && (!j.interested || on("saviSavePausedHovers"))
                && (!j.requires_transcript_sync
                    || on("transcriptSync.enabled"));
            j.available_at <= now
                && (!interested_only || j.interested)
                && j.attempts < 5
                && (matches!(j.status.as_str(), "queued" | "retry" | "running")
                    || (j.status == "ready" && j.interested)
                    || resume)
        })
        .min_by_key(|(_, j)| (!j.interested, j.available_at))
        .map(|(key, _)| key.clone());
    let Some(j) = key.and_then(|key| i.review_jobs.get_mut(&key)) else {
        return Ok(None);
    };
    j.status = "running".into();
    j.attempts += 1;
    j.lease = uuid::Uuid::new_v4().to_string();
    j.available_at = now + lease_ms;
    Ok(Some(j.clone()))
}
pub(super) async fn review_finish(
    store: &InMemoryStore,
    job: &crate::review_pipeline::Job,
    analysis: Option<crate::review_pipeline::Analysis>,
    error: Option<String>,
    now: i64,
) -> anyhow::Result<bool> {
    let mut i = store.inner.lock().unwrap();
    let Some(j) = i.review_jobs.get_mut(&(job.user.clone(), job.id.clone()))
    else {
        return Ok(false);
    };
    if j.lease != job.lease || j.status != "running" || j.available_at <= now {
        return Ok(false);
    }
    let pending = error.as_deref() == Some("provider_pending");
    let daily_wait = error.as_deref() == Some("analysis_daily_budget");
    let budget_wait = daily_wait
        || error.as_deref() == Some("provider_budget_or_stale_lease");
    let disabled = error.as_deref() == Some("disabled");
    if pending || budget_wait || disabled {
        j.attempts = 0;
    }
    j.status = if error
        .as_deref()
        .is_some_and(crate::review_pipeline::brainbase::permanent)
    {
        "failed"
    } else if error.as_deref() == Some("disabled") {
        "paused"
    } else if error.as_deref() == Some("needs_context") {
        "deferred"
    } else if analysis.is_some() {
        "ready"
    } else if j.attempts >= 5 {
        "failed"
    } else {
        "retry"
    }
    .into();
    j.analysis = analysis;
    j.error = error;
    j.available_at = if daily_wait && j.interested && !job.interested {
        now
    } else if daily_wait {
        (now.div_euclid(86400000) + 1) * 86400000
    } else if budget_wait {
        now + 60_000
    } else if pending {
        now + 10_000
    } else if j.analysis.is_some() || disabled {
        now
    } else {
        now + 30_000 * (1_i64 << j.attempts.min(5))
    };
    Ok(true)
}
