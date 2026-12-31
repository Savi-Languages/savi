use super::*;

fn visible(e: &TokenEncounter) -> bool {
    !matches!(
        e.encounter_context.as_str(),
        "review_production" | "review_comprehension"
    )
}

pub(super) async fn pending_history_forms(
    store: &InMemoryStore,
    user: &str,
    lang: &str,
) -> anyhow::Result<Vec<String>> {
    let inner = store.inner.lock().unwrap();
    let indexed = inner.history_forms.get(&(user.into(), lang.into()));
    let mut forms = HashSet::new();
    for (owner, _, e) in &inner.encounters {
        if owner == user
            && e.lang == lang
            && visible(e)
            && e.surface.len() <= 512
            && !indexed.is_some_and(|i| i.contains_key(&e.surface))
        {
            forms.insert(e.surface.clone());
            if forms.len() == 501 {
                break;
            }
        }
    }
    Ok(forms.into_iter().collect())
}

pub(super) async fn index_history_forms(
    store: &InMemoryStore,
    user: &str,
    lang: &str,
    forms: Vec<(String, Option<String>)>,
) -> anyhow::Result<()> {
    store
        .inner
        .lock()
        .unwrap()
        .history_forms
        .entry((user.into(), lang.into()))
        .or_default()
        .extend(forms);
    Ok(())
}

pub(super) async fn history_cutoff(
    store: &InMemoryStore,
    user: &str,
    lang: &str,
    term: &str,
    clear: Option<i64>,
) -> anyhow::Result<Option<i64>> {
    let mut inner = store.inner.lock().unwrap();
    let key = (user.into(), lang.into(), term.into());
    if let Some(through) = clear {
        if let Some(checks) = inner.history_checks.get_mut(&key) {
            checks.retain(|c| c.at > through);
        }
        inner
            .history_clears
            .entry(key.clone())
            .and_modify(|t| *t = (*t).max(through))
            .or_insert(through);
    }
    Ok(inner.history_clears.get(&key).copied())
}

fn recent_and_first<T: Clone>(mut rows: Vec<&T>) -> Vec<T> {
    if rows.len() > 100 {
        let first = rows.pop().unwrap();
        rows.truncate(100);
        rows.push(first);
    }
    rows.into_iter().cloned().collect()
}

pub(super) async fn history_checks(
    store: &InMemoryStore,
    user: &str,
    lang: &str,
    term: &str,
) -> anyhow::Result<Vec<crate::watch_review::LineCheck>> {
    let inner = store.inner.lock().unwrap();
    let key = (user.into(), lang.into(), term.into());
    let mut rows: Vec<_> = inner
        .history_checks
        .get(&key)
        .into_iter()
        .flatten()
        .collect();
    rows.sort_by(|a, b| (b.at, &b.id).cmp(&(a.at, &a.id)));
    Ok(recent_and_first(rows))
}

pub(super) async fn word_history(
    store: &InMemoryStore,
    user: &str,
    lang: &str,
    term: &str,
) -> anyhow::Result<(Vec<TokenEncounter>, Vec<ReviewEvent>)> {
    let inner = store.inner.lock().unwrap();
    let indexed = inner.history_forms.get(&(user.into(), lang.into()));
    let cutoff =
        inner
            .history_clears
            .get(&(user.into(), lang.into(), term.into()));
    let mut encounters = inner
        .encounters
        .iter()
        .filter(|(u, _, e)| {
            u == user
                && e.lang == lang
                && visible(e)
                && cutoff.is_none_or(|at| e.occurred_at_ms > *at)
                && (e.surface == term
                    || indexed
                        .and_then(|i| i.get(&e.surface))
                        .and_then(Option::as_deref)
                        == Some(term))
        })
        .map(|(_, _, e)| e)
        .collect::<Vec<_>>();
    let mut ratings = inner
        .reviews
        .iter()
        .filter(|(u, _, r)| {
            u == user
                && r.lang == lang
                && r.lemma == term
                && (1..=4).contains(&r.rating)
                && cutoff.is_none_or(|at| r.occurred_at_ms > *at)
        })
        .map(|(_, _, r)| r)
        .collect::<Vec<_>>();
    encounters.sort_by(|a, b| {
        (b.occurred_at_ms, &b.id).cmp(&(a.occurred_at_ms, &a.id))
    });
    ratings.sort_by(|a, b| {
        (b.occurred_at_ms, &b.id).cmp(&(a.occurred_at_ms, &a.id))
    });
    Ok((recent_and_first(encounters), recent_and_first(ratings)))
}
