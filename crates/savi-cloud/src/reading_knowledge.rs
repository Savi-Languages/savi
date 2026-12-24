//! Shared read-only evidence for books and captured transcripts. Lookup
//! identity is deliberately separate from vocabulary reportability.
use crate::{
    deck_cache::Projections,
    error::ApiResult,
    watch_selection::{self, KnowledgeSnapshot},
    AppState,
};
use savi_core::{
    review::{self, Direction},
    vocab::Bucket,
};
use std::{collections::HashMap, sync::Arc};

pub(crate) struct ReadingKnowledge {
    pub(crate) projection: Arc<Projections>,
    anki: Arc<HashMap<String, bool>>,
    pub baseline: &'static str,
    pub observed_at_ms: Option<i64>,
}
impl ReadingKnowledge {
    pub(crate) fn without_imports(projection: Arc<Projections>) -> Self {
        Self {
            projection,
            anki: Arc::new(HashMap::new()),
            baseline: "open_world",
            observed_at_ms: None,
        }
    }
    pub async fn load(
        s: &Arc<AppState>,
        user: &str,
        lang: &str,
    ) -> ApiResult<Self> {
        let evidence = Self::evidence(s, user, lang).await?;
        // Observe the cutover before selecting the projection, so retiring Anki
        // and loading the Savi baseline happen in the same response.
        let projection = crate::routes::projections(s, user, lang).await?;
        let current = evidence.current_at(lang, savi_core::event::now_ms());
        Ok(Self::from_evidence(projection, &evidence, current))
    }
    pub async fn evidence(
        s: &Arc<AppState>,
        user: &str,
        lang: &str,
    ) -> ApiResult<Arc<crate::reading_evidence_cache::Evidence>> {
        // The indexed import marker is authoritative across instances. Never
        // reuse a pre-cutover Anki cache, even while its TTL is still fresh.
        if lang == "ja" && s.store.review_imported(user).await? {
            s.deck_cache.observe_imported(user);
            return Ok(Arc::new(crate::reading_evidence_cache::Evidence::new(
                None,
                "open_world",
            )));
        }
        let evidence = s
            .reading_evidence_cache
            .load(user, lang, || async {
                let raw = s
                    .store
                    .watch_context_get(user, &format!("anki:{lang}"))
                    .await?;
                let mut malformed = false;
                let snapshot = raw.and_then(|raw| {
                    match serde_json::from_str::<KnowledgeSnapshot>(&raw) {
                        Ok(value) if value.lang == lang => Some(value),
                        _ => {
                            malformed = true;
                            crate::savi_warn!(
                                "reading_evidence \
                 unavailable reason=invalid_snapshot"
                            );
                            None
                        }
                    }
                });
                Ok(crate::reading_evidence_cache::Evidence::new(
                    snapshot,
                    if malformed {
                        "open_world"
                    } else {
                        watch_selection::knowledge_baseline(s, user).await?
                    },
                ))
            })
            .await?;
        Ok(evidence)
    }
    pub fn from_evidence(
        projection: Arc<Projections>,
        evidence: &crate::reading_evidence_cache::Evidence,
        current: bool,
    ) -> Self {
        let snapshot = evidence.snapshot.as_ref();
        let anki = if current {
            evidence.anki.clone()
        } else {
            Arc::new(HashMap::new())
        };
        Self {
            projection,
            anki,
            baseline: evidence.baseline,
            observed_at_ms: snapshot.map(|v| v.1),
        }
    }
    pub fn status(
        &self,
        lemma: &str,
        surface: &str,
        reportable: bool,
    ) -> Option<&'static str> {
        if !reportable {
            return None;
        }
        let agg = self.projection.aggs.get(lemma);
        let reviewed = self
            .projection
            .deck
            .cards
            .get(&(lemma.to_owned(), Direction::Comprehension))
            .is_some_and(|c| c.senses.values().any(|v| v.reviews > 0));
        let matching = [self.anki.get(lemma), self.anki.get(surface)];
        Some(
            if matching.iter().any(|v| v.is_some_and(|v| *v))
                || agg.and_then(|a| a.bucket()) == Some(Bucket::Known)
                || (reviewed
                    && self
                        .projection
                        .deck
                        .cards
                        .get(&(lemma.to_owned(), Direction::Comprehension))
                        .is_some_and(review::is_mature))
            {
                "known"
            } else if reviewed || matching.iter().any(|v| v.is_some()) {
                "studied"
            } else if agg.is_some() {
                "encountered"
            } else if self.baseline == "recorded_history_complete" {
                "new_to_baseline"
            } else {
                "no_evidence"
            },
        )
    }
}
