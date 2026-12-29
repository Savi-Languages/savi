use super::*;

pub(super) async fn chat_session_put(
    store: &InMemoryStore,
    user_id: &str,
    mut row: ChatSessionRow,
) -> anyhow::Result<ChatWrite<()>> {
    let mut inner = store.inner.lock().unwrap();
    // Mirrors the Postgres `GREATEST`: part_count never goes down, so a
    // re-plan that rewrites the head cannot strand the turns already
    // appended.
    if let Some((_, existing)) = inner
        .chat_sessions
        .iter()
        .find(|(u, r)| u == user_id && r.id == row.id)
    {
        if existing.deleted_at_ms.is_some() {
            return Ok(ChatWrite::Deleted);
        }
        row.part_count = row.part_count.max(existing.part_count);
        // As the Postgres upsert does: a scene keeps the language and the
        // start it was created with. The two used to differ here, so a
        // test against this store passed what Postgres did not do.
        row.lang = existing.lang.clone();
        row.started_at_ms = existing.started_at_ms;
    }
    inner
        .chat_sessions
        .retain(|(u, r)| !(u == user_id && r.id == row.id));
    row.deleted_at_ms = None;
    inner.chat_sessions.push((user_id.to_string(), row));
    Ok(ChatWrite::Done(()))
}

pub(super) async fn chat_session_append(
    store: &InMemoryStore,
    user_id: &str,
    id: &str,
    turn: ChatTurnUpdate,
) -> anyhow::Result<ChatWrite<ChatSessionRow>> {
    let mut inner = store.inner.lock().unwrap();
    let Some((_, row)) = inner
        .chat_sessions
        .iter_mut()
        .find(|(u, r)| u == user_id && r.id == id)
    else {
        return Ok(ChatWrite::Missing);
    };
    if row.deleted_at_ms.is_some() {
        row.part_count = row.part_count.max(turn.part_count);
        return Ok(ChatWrite::Deleted);
    }
    row.covered_lemmas = turn.covered_lemmas;
    row.turn_count = turn.turn_count;
    row.outcome = turn.outcome;
    row.part_count = row.part_count.max(turn.part_count);
    row.ended_at_ms = turn.ended_at_ms;
    row.updated_at_ms = turn.updated_at_ms;
    Ok(ChatWrite::Done(row.clone()))
}

pub(super) async fn chat_sessions(
    store: &InMemoryStore,
    user_id: &str,
    lang: Option<&str>,
) -> anyhow::Result<Vec<ChatSessionRow>> {
    let inner = store.inner.lock().unwrap();
    let mut out: Vec<ChatSessionRow> = inner
        .chat_sessions
        .iter()
        .filter(|(u, r)| {
            u == user_id
                && r.deleted_at_ms.is_none()
                && lang.is_none_or(|l| r.lang == l)
        })
        .map(|(_, r)| r.clone())
        .collect();
    out.sort_by(|a, b| {
        b.started_at_ms.cmp(&a.started_at_ms).then(a.id.cmp(&b.id))
    });
    Ok(out)
}

pub(super) async fn chat_session(
    store: &InMemoryStore,
    user_id: &str,
    id: &str,
) -> anyhow::Result<Option<ChatSessionRow>> {
    let inner = store.inner.lock().unwrap();
    Ok(inner
        .chat_sessions
        .iter()
        .find(|(u, r)| u == user_id && r.id == id)
        .map(|(_, r)| r.clone()))
}

pub(super) async fn chat_session_tombstone(
    store: &InMemoryStore,
    user_id: &str,
    id: &str,
    at_ms: i64,
) -> anyhow::Result<Option<ChatSessionRow>> {
    let mut inner = store.inner.lock().unwrap();
    let Some((_, row)) = inner
        .chat_sessions
        .iter_mut()
        .find(|(u, r)| u == user_id && r.id == id)
    else {
        return Ok(None);
    };
    row.deleted_at_ms = row.deleted_at_ms.or(Some(at_ms));
    row.title.clear();
    row.goal.clear();
    row.target_lemmas.clear();
    row.covered_lemmas.clear();
    Ok(Some(row.clone()))
}
