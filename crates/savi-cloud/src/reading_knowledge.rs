//! Shared read-only evidence for books and captured transcripts. Lookup identity
//! is deliberately separate from vocabulary reportability.
use crate::{
    deck_cache::Projections,
    error::{ApiError, ApiResult},
    watch_selection::{self, KnowledgeSnapshot},
    AppState,
};
use savi_core::{
    review::{self, Direction},
    vocab::Bucket,
};
use std::{
    collections::HashMap,
    sync::Arc,
};

pub(crate) struct ReadingKnowledge {
    projection: Arc<Projections>,
    anki: HashMap<String, bool>,
    pub baseline: &'static str,
    pub observed_at_ms: Option<i64>,
}
impl ReadingKnowledge {
    pub async fn load(s: &Arc<AppState>, user: &str, lang: &str) -> ApiResult<Self> {
        let projection = crate::routes::projections(s, user, lang).await?;
        Self::with_projection(s, user, lang, projection).await
    }
    pub async fn with_projection(s: &Arc<AppState>, user: &str, lang: &str, projection: Arc<Projections>) -> ApiResult<Self> {
        let evidence = Self::evidence(s, user, lang).await?;
        Ok(Self::from_evidence(lang, projection, &evidence))
    }
    pub async fn evidence(s: &Arc<AppState>, user: &str, lang: &str) -> ApiResult<Arc<crate::reading_evidence_cache::Evidence>> {
        let evidence = s.reading_evidence_cache.load(user, lang, || async {
        let snapshot = s
            .store
            .watch_context_get(user, &format!("anki:{lang}"))
            .await?
            .map(|raw| serde_json::from_str::<KnowledgeSnapshot>(&raw))
            .transpose()
            .map_err(|_| ApiError::internal("Anki evidence needs refreshing"))?;
        Ok(crate::reading_evidence_cache::Evidence::new(snapshot, watch_selection::knowledge_baseline(s, user).await?))
        }).await?;
        Ok(evidence)
    }
    pub fn from_evidence(lang: &str, projection: Arc<Projections>, evidence: &crate::reading_evidence_cache::Evidence) -> Self {
        let snapshot = evidence.snapshot.as_ref();
        let now = savi_core::event::now_ms();
        let mut anki = HashMap::new();
        if let Some(snapshot) = snapshot.as_ref().filter(|v| {
            v.lang == lang && v.observed_at_ms <= now && now - v.observed_at_ms <= 30 * 86400000
        }) {
            for entry in &snapshot.entries {
                let known = entry.reviewed
                    && !entry.suspended
                    && entry.interval_days >= savi_core::vocab::MATURE_INTERVAL_DAYS;
                anki.entry(entry.text.clone())
                    .and_modify(|v| *v |= known)
                    .or_insert(known);
            }
        }
        Self {
            projection,
            anki,
            baseline: evidence.baseline,
            observed_at_ms: snapshot.map(|v| v.observed_at_ms),
        }
    }
    pub fn status(&self, lemma: &str, surface: &str, reportable: bool) -> Option<&'static str> {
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
                || (reviewed && self.projection.deck.cards.get(&(lemma.to_owned(),Direction::Comprehension)).is_some_and(review::is_mature))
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
