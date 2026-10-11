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
    // One indexed revision read detects corrections made on any cloud instance.
    // The vocabulary list and analyzer are only revisited when it changes.
    let revision = state.store.review_revision(user).await?;
    if let Some(hit) = state.deck_cache.knowledge_get(user, lang, &base, revision) {
        return Ok(hit);
    }
    let records = state.store.review_knowledge(user, &[]).await?;
    let mut view = (*base).clone();
    view.knowledge_revision = revision;
    apply(&mut view, &records, &state.analyzers);
    let view = Arc::new(view);
    state
        .deck_cache
        .knowledge_put(user, lang, base, view.clone());
    Ok(view)
}

fn apply(view: &mut Projections, records: &[Knowledge], analyzers: &AnalyzerRegistry) {
    let Some(analyzer) = analyzers.get("ja") else {
        return;
    };
    let mut decisions = HashMap::new();
    let mut ordered: Vec<_> = records.iter().collect();
    ordered.sort_by_key(|r| r.source.starts_with("word_"));
    for record in ordered {
        let bucket = match record.source.as_str() {
            "confirmed" | "established_prior_study" | "word_confirmed" => Bucket::Known,
            "learning" | "word_learning" => Bucket::WordBox,
            _ => continue,
        };
        for form in &record.forms {
            let tokens = analyzer.analyze(form);
            let lexical: Vec<_> = tokens.iter().filter(|t| t.is_reportable()).collect();
            // Never propagate an expression's coverage to arbitrary components.
            // A single lexical token plus conjugation auxiliaries is one word.
            if lexical.len() != 1
                || tokens
                    .iter()
                    .any(|t| !t.is_reportable() && !matches!(t.pos.as_str(), "助動詞" | "助詞"))
            {
                continue;
            }
            let lemma = lexical[0].lemma.clone();
            decisions
                .entry(lemma)
                .and_modify(|b| {
                    if bucket == Bucket::WordBox || record.source.starts_with("word_") {
                        *b = bucket;
                    }
                })
                .or_insert(bucket);
        }
    }
    for (lemma, bucket) in decisions {
        let agg = view.aggs.entry(lemma).or_default();
        // Deliberate generic Learn/flag actions outrank an imported baseline.
        let requested_learning = agg
            .latest_box_at
            .is_some_and(|b| agg.latest_known_at.is_none_or(|k| b >= k));
        let result = if requested_learning {
            Bucket::WordBox
        } else {
            bucket
        };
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
    async fn shared_revision_refreshes_cached_coverage_without_refolding_events() {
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
        let after = overlay(&state, "u", "ja", base.clone()).await.unwrap();
        assert_eq!(after.aggs["食べる"].bucket(), Some(Bucket::Known));
        let hit = overlay(&state, "u", "ja", base.clone()).await.unwrap();
        assert!(Arc::ptr_eq(&after, &hit));
        assert!(base.aggs.is_empty());
        assert_eq!(state.deck_cache.builds("u", "ja"), 1);
        assert!(overlay(&state, "other", "ja", base)
            .await
            .unwrap()
            .aggs
            .is_empty());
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
        let restored: savi_core::vocab::LemmaAgg = serde_json::from_str(&serialized).unwrap();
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
