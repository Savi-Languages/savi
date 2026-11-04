//! Coarse word consumers share Savi knowledge without changing study history.
//! Review still resolves contextual senses; this view is for word-level labels.
use super::Knowledge;
use crate::{deck_cache::Projections, error::ApiError, AppState};
use savi_core::{analyzer::AnalyzerRegistry, vocab::Bucket};
use std::{collections::HashMap, sync::Arc};

pub async fn overlay(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
    base: Arc<Projections>,
) -> Result<Arc<Projections>, ApiError> {
    if lang != "ja" {
        return Ok(base);
    }
    // Warm subtitle requests never touch Postgres. Local writes invalidate;
    // sibling-instance changes become visible within five seconds.
    let revision = revision(state, user).await?;
    if let Some(hit) =
        state.deck_cache.knowledge_get(user, lang, &base, revision)
    {
        return Ok(hit);
    }
    let decisions = buckets(state, user, revision).await?;
    let mut view = (*base).clone();
    view.knowledge_revision = revision;
    apply_decisions(&mut view, &decisions);
    let view = Arc::new(view);
    state
        .deck_cache
        .knowledge_put(user, lang, base, view.clone());
    Ok(view)
}

async fn revision(state: &Arc<AppState>, user: &str) -> Result<i64, ApiError> {
    if let Some(hit) = state.deck_cache.knowledge_revision(user) {
        return Ok(hit);
    }
    let lock = state.deck_cache.revision_lock(user);
    let _gate = lock.lock().await;
    if let Some(hit) = state.deck_cache.knowledge_revision(user) {
        return Ok(hit);
    }
    let generation = state.deck_cache.revision_generation();
    let revision = state.store.review_revision(user).await?;
    state.deck_cache.cache_revision(user, revision, generation);
    Ok(revision)
}

/// Normalized vocabulary is cached independently of changing exposure folds.
/// The per-instance gate coalesces cold callers; the byte budget bounds all
/// accounts.
pub async fn buckets(
    state: &Arc<AppState>,
    user: &str,
    revision: i64,
) -> Result<Arc<HashMap<String, Bucket>>, ApiError> {
    let hit = || {
        state.deck_cache.vocabulary.lock().ok().and_then(|c| {
            c.get(user)
                .filter(|(r, _)| *r == revision)
                .map(|(_, v)| v.clone())
        })
    };
    if let Some(hit) = hit() {
        return Ok(hit);
    }
    let _gate = state.deck_cache.vocabulary_gate.lock().await;
    if let Some(hit) = hit() {
        return Ok(hit);
    }
    let records = state.store.review_all_knowledge(user).await?;
    let values = Arc::new(decisions(&records, &state.analyzers));
    let size = |v: &HashMap<String, Bucket>| {
        v.keys().map(|k| k.capacity() + 80).sum::<usize>()
    };
    let bytes = size(&values);
    if let Ok(mut cache) = state.deck_cache.vocabulary.lock() {
        cache.remove(user);
        while !cache.is_empty()
            && (cache.len() >= 64
                || cache.values().map(|(_, v)| size(v)).sum::<usize>() + bytes
                    > 16 * 1024 * 1024)
        {
            let key = cache.keys().next().unwrap().clone();
            cache.remove(&key);
        }
        if bytes <= 16 * 1024 * 1024 {
            cache.insert(user.into(), (revision, values.clone()));
        }
    }
    Ok(values)
}
#[cfg(test)]
fn apply(
    view: &mut Projections,
    records: &[Knowledge],
    analyzers: &AnalyzerRegistry,
) {
    apply_decisions(view, &decisions(records, analyzers));
}
fn decisions(
    records: &[Knowledge],
    analyzers: &AnalyzerRegistry,
) -> HashMap<String, Bucket> {
    let Some(analyzer) = analyzers.get("ja") else {
        return HashMap::new();
    };
    let mut decisions = HashMap::new();
    let mut ordered: Vec<_> = records.iter().collect();
    ordered.sort_by_key(|r| (r.source.starts_with("word_"), &r.id));
    for record in ordered {
        let bucket = match record.source.as_str() {
            "confirmed" | "established_prior_study" | "word_confirmed" => {
                Bucket::Known
            }
            "learning" | "word_learning" => Bucket::WordBox,
            _ => continue,
        };
        for form in &record.forms {
            let tokens = analyzer.analyze(form);
            let lexical: Vec<_> =
                tokens.iter().filter(|t| t.is_reportable()).collect();
            // Never propagate an expression's coverage to arbitrary components.
            // A single lexical token plus conjugation auxiliaries is one word.
            if lexical.len() != 1
                || tokens.iter().any(|t| {
                    !t.is_reportable()
                        && !matches!(t.pos.as_str(), "助動詞" | "助詞")
                })
            {
                continue;
            }
            let lemma = lexical[0].lemma.clone();
            decisions
                .entry(lemma)
                .and_modify(|b| {
                    if bucket == Bucket::WordBox
                        || record.source.starts_with("word_")
                    {
                        *b = bucket;
                    }
                })
                .or_insert(bucket);
        }
    }
    decisions
}
fn apply_decisions(
    view: &mut Projections,
    decisions: &HashMap<String, Bucket>,
) {
    for (lemma, bucket) in decisions {
        let bucket = *bucket;
        let agg = view.aggs.entry(lemma.clone()).or_default();
        // The revisioned decision already includes the latest generic
        // correction. A cached exposure fold can predate that correction on
        // another instance.
        let result = bucket;
        // No invented "learned today" credit for a one-time baseline.
        if agg.bucket() != Some(result) {
            agg.bucket_since_ms = None;
        }
        agg.knowledge_bucket = Some(result);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn shared_revision_refreshes_cached_coverage_without_refolding_events(
    ) {
        use crate::store::{InMemoryStore, Store};
        let store = Arc::new(InMemoryStore::default());
        let state = Arc::new(AppState {
            store: store.clone(),
            auth: crate::auth::Auth::Dev,
            analyzers: Default::default(),
            deck_cache: Default::default(),
            reading_evidence_cache: Default::default(),
            coverage_cache: Default::default(),
            distribution_cache: Default::default(),
            target_locks: Default::default(),
            drive: None,
            ai: None,
            posters: None,
            media: None,
            subs: Arc::new(crate::opensubs::UreqOpenSubtitles),
            objects: None,
            stt: None,
            seal_key: None,
        });
        let base = state.deck_cache.put(
            "u",
            "ja",
            Default::default(),
            Default::default(),
            0,
            0,
            0,
            0,
        );
        let before = overlay(&state, "u", "ja", base.clone()).await.unwrap();
        assert!(before.aggs.is_empty());
        store
            .review_import(
                "u",
                vec![Knowledge {
                    id: "eat".into(),
                    forms: vec!["食べる".into()],
                    meaning: "eat".into(),
                    source: "confirmed".into(),
                    points: vec![],
                }],
            )
            .await
            .unwrap();
        // A direct store write simulates another Cloud Run instance.
        assert!(overlay(&state, "u", "ja", base.clone())
            .await
            .unwrap()
            .aggs
            .is_empty());
        state.deck_cache.expire_knowledge_revision("u");
        let after = overlay(&state, "u", "ja", base.clone()).await.unwrap();
        assert_eq!(after.aggs["食べる"].bucket(), Some(Bucket::Known));
        let hit = overlay(&state, "u", "ja", base.clone()).await.unwrap();
        assert!(Arc::ptr_eq(&after, &hit));
        assert!(base.aggs.is_empty());
        assert_eq!(state.deck_cache.builds("u", "ja"), 1);
        let reads = store.vocabulary_snapshot_reads();
        let revision_reads = store.revision_reads();
        for n in 1..100 {
            let changed = state.deck_cache.put(
                "u",
                "ja",
                Default::default(),
                Default::default(),
                n,
                n,
                0,
                0,
            );
            let view = overlay(&state, "u", "ja", changed).await.unwrap();
            assert_eq!(view.aggs["食べる"].bucket(), Some(Bucket::Known));
        }
        assert_eq!(
            store.revision_reads(),
            revision_reads,
            "warm subtitle projections must not query the revision per line"
        );
        assert_eq!(
            store.vocabulary_snapshot_reads(),
            reads,
            "new exposure folds must not download vocabulary again"
        );

        // Local knowledge mutations invalidate immediately, without refolding
        // history.
        crate::routes::ingest(
            &state,
            "u",
            savi_core::sync::EventBatch {
                actions: vec![savi_core::encounter::LearningAction::flagged(
                    "ja",
                    "食べる",
                    None,
                )],
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let corrected = overlay(&state, "u", "ja", base.clone()).await.unwrap();
        assert_eq!(corrected.aggs["食べる"].bucket(), Some(Bucket::WordBox));
        assert_eq!(store.revision_reads(), revision_reads + 1);

        assert!(overlay(&state, "other", "ja", base)
            .await
            .unwrap()
            .aggs
            .is_empty());
    }
    #[test]
    fn fresh_known_correction_overrides_a_stale_learning_fold() {
        let cache = crate::deck_cache::DeckCache::default();
        let base = cache.put(
            "u",
            "ja",
            Default::default(),
            Default::default(),
            0,
            0,
            0,
            0,
        );
        let mut view = (*base).clone();
        view.aggs.entry("食べる".into()).or_default().latest_box_at = Some(100);
        apply_decisions(
            &mut view,
            &HashMap::from([("食べる".into(), Bucket::Known)]),
        );
        assert_eq!(view.aggs["食べる"].bucket(), Some(Bucket::Known));
        assert_eq!(
            view.aggs["食べる"].latest_box_at,
            Some(100),
            "history remains immutable"
        );
        apply_decisions(
            &mut view,
            &HashMap::from([("食べる".into(), Bucket::WordBox)]),
        );
        assert_eq!(view.aggs["食べる"].bucket(), Some(Bucket::WordBox));
    }
    #[test]
    fn coverage_preserves_history_and_does_not_split_expressions() {
        let cache = crate::deck_cache::DeckCache::default();
        let base = cache.put(
            "u",
            "ja",
            Default::default(),
            Default::default(),
            0,
            0,
            0,
            0,
        );
        let mut view = (*base).clone();
        let records = vec![
            Knowledge {
                id: "eat".into(),
                forms: vec!["食べる".into(), "食べない".into()],
                meaning: "eat".into(),
                source: "confirmed".into(),
                points: vec![],
            },
            Knowledge {
                id: "idiom".into(),
                forms: vec!["白紙に戻す".into()],
                meaning: "start over".into(),
                source: "confirmed".into(),
                points: vec![],
            },
        ];
        apply(&mut view, &records, &AnalyzerRegistry::default());
        assert_eq!(view.aggs["食べる"].bucket(), Some(Bucket::Known));
        assert_eq!(view.aggs["食べる"].exposures, 0);
        assert_eq!(view.aggs["食べる"].first_seen_ms, None);
        assert!(!view.aggs.contains_key("白紙"));
        assert!(!view.aggs.contains_key("戻す"));
        assert!(!view.aggs.contains_key("食べ物"));
        assert!(base.aggs.is_empty());
        let serialized = serde_json::to_string(&view.aggs["食べる"]).unwrap();
        let restored: savi_core::vocab::LemmaAgg =
            serde_json::from_str(&serialized).unwrap();
        assert_eq!(
            restored.bucket(),
            None,
            "coverage must never enter persisted event folds"
        );
        let mut learning = records[0].clone();
        learning.source = "learning".into();
        apply(&mut view, &[learning], &AnalyzerRegistry::default());
        assert_eq!(view.aggs["食べる"].bucket(), Some(Bucket::WordBox));
    }
}
