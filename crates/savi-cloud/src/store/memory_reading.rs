use super::*;

pub(super) async fn reading_list(
    store: &InMemoryStore,
    user: &str,
) -> anyhow::Result<Vec<crate::reading::Summary>> {
    let inner = store.inner.lock().unwrap();
    let mut rows: Vec<_> = inner
        .reading
        .iter()
        .filter(|((u, _), _)| u == user)
        .map(|(_, r)| r.summary())
        .collect();
    rows.sort_by(|a, b| {
        b.updated_at_ms
            .cmp(&a.updated_at_ms)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(rows)
}
pub(super) async fn reading_get(
    store: &InMemoryStore,
    user: &str,
    id: &str,
) -> anyhow::Result<Option<crate::reading::Record>> {
    Ok(store
        .inner
        .lock()
        .unwrap()
        .reading
        .get(&(user.into(), id.into()))
        .cloned())
}
pub(super) async fn reading_create(
    store: &InMemoryStore,
    user: &str,
    record: crate::reading::Record,
) -> anyhow::Result<(crate::reading::Record, bool)> {
    let mut inner = store.inner.lock().unwrap();
    let key = (user.into(), record.document.id.clone());
    if let Some(old) = inner.reading.get(&key) {
        return Ok((old.clone(), false));
    }
    inner.reading.insert(key, record.clone());
    Ok((record, true))
}
pub(super) async fn reading_update(
    store: &InMemoryStore,
    user: &str,
    id: &str,
    version: i64,
    progress: crate::reading::Progress,
) -> anyhow::Result<Option<crate::reading::Record>> {
    let mut inner = store.inner.lock().unwrap();
    let Some(row) = inner.reading.get_mut(&(user.into(), id.into())) else {
        return Ok(None);
    };
    if row.version != version {
        return Ok(None);
    }
    row.progress = progress;
    row.version += 1;
    row.updated_at_ms = savi_core::event::now_ms();
    Ok(Some(row.clone()))
}
