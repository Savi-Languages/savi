use super::*;

pub(super) async fn review_content(
    store: &InMemoryStore,
    user: &str,
    source: &str,
) -> anyhow::Result<Option<crate::review_pipeline::content::Manifest>> {
    Ok(store
        .inner
        .lock()
        .unwrap()
        .review_content
        .get(&(user.into(), source.into()))
        .cloned())
}
pub(super) async fn review_commit_content(
    store: &InMemoryStore,
    user: &str,
    commit: &crate::review_pipeline::content::ContentCommit,
) -> anyhow::Result<Option<crate::review_pipeline::content::Manifest>> {
    let mut i = store.inner.lock().unwrap();
    let key = (user.into(), commit.source_id.clone());
    let old = i.review_content.get(&key).cloned();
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
    for id in &next.analysis_ids {
        anyhow::ensure!(
            i.review_jobs
                .get(&(user.into(), id.clone()))
                .is_some_and(
                    |j| j.line.episode_id.replace(':', "_") == next.episode_id
                ),
            "Snapshot contains an unavailable or different episode cue"
        );
    }
    i.review_content.insert(key, next.clone());
    let interested: HashSet<_> = i
        .review_jobs
        .values()
        .filter(|j| j.user == user && j.interested)
        .map(crate::review_pipeline::content::cue_key)
        .collect();
    let referenced: HashSet<_> = i
        .review_content
        .iter()
        .filter(|((u, _), m)| u == user && !m.deleted)
        .flat_map(|(_, m)| m.analysis_ids.iter().cloned())
        .collect();
    let committed_cues: HashSet<_> = next
        .analysis_ids
        .iter()
        .filter_map(|id| i.review_jobs.get(&(user.into(), id.clone())))
        .map(crate::review_pipeline::content::cue_key)
        .collect();
    for j in i.review_jobs.values_mut().filter(|j| j.user == user) {
        let episode = j.line.episode_id.replace(':', "_");
        if (episode == next.episode_id
            || old.as_ref().is_some_and(|m| m.episode_id == episode))
            && !referenced.contains(&j.id)
            && (next.deleted
                || !j.interested
                || committed_cues
                    .contains(&crate::review_pipeline::content::cue_key(j))
                || old.as_ref().is_some_and(|m| m.analysis_ids.contains(&j.id)))
        {
            j.status = "superseded".into();
            j.lease.clear();
            j.analysis = None;
            j.error = Some("source_changed".into());
        }
    }
    for id in &next.analysis_ids {
        if let Some(j) = i.review_jobs.get_mut(&(user.into(), id.clone())) {
            j.interested |= interested
                .contains(&crate::review_pipeline::content::cue_key(j));
            if matches!(j.status.as_str(), "staged" | "superseded") {
                j.status = "queued".into();
                j.lease.clear();
                j.attempts = 0;
                j.available_at = 0;
                j.error = None;
            }
        }
    }
    Ok(Some(next))
}
pub(super) async fn review_worker_heartbeat(
    store: &InMemoryStore,
    now: i64,
) -> anyhow::Result<()> {
    let mut i = store.inner.lock().unwrap();
    i.review_worker_seen = Some(i.review_worker_seen.unwrap_or(0).max(now));
    Ok(())
}
pub(super) async fn review_worker_seen(
    store: &InMemoryStore,
) -> anyhow::Result<Option<i64>> {
    Ok(store.inner.lock().unwrap().review_worker_seen)
}
pub(super) async fn review_imported(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<bool> {
    Ok(store
        .inner
        .lock()
        .unwrap()
        .review_bootstrapped
        .contains(user))
}
