//! Small knowledge overlays for a client-owned transcript. Cache identities are
//! account scoped; no transcript, AI call, database table or polling scheduler.

use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    reading_knowledge::ReadingKnowledge,
    AppState,
};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverageBody {
    lang: String,
    terms: Option<Vec<Term>>,
    terms_key: Option<String>,
    previous: Option<String>,
    #[serde(default)]
    fresh: bool,
}

#[derive(Deserialize, Serialize)]
struct Term {
    lemma: String,
    surface: String,
    reportable: bool,
}

#[derive(Serialize)]
struct Label {
    bucket: Option<savi_core::vocab::Bucket>,
    status: Option<&'static str>,
}

struct Entry {
    terms: Arc<Vec<Term>>,
    labels: Vec<Label>,
    revision: String,
    projection: (i64, i64, i64, i64),
    evidence: String,
    evidence_current: bool,
    created: Instant,
    bytes: usize,
}

struct Cached {
    entry: Arc<Entry>,
    touched: Instant,
}

#[derive(Default)]
pub struct CoverageCache {
    entries: Mutex<HashMap<(String, String, String), Cached>>,
    #[cfg(test)]
    builds: std::sync::atomic::AtomicU64,
}

impl CoverageCache {
    fn get(&self, key: &(String, String, String)) -> Option<Arc<Entry>> {
        let mut entries = self.entries.lock().ok()?;
        let cached = entries.get_mut(key)?;
        if cached.touched.elapsed() >= Duration::from_secs(1800)
            || cached.entry.created.elapsed() >= Duration::from_secs(43200)
        {
            return None;
        }
        cached.touched = Instant::now();
        Some(cached.entry.clone())
    }
    fn put(&self, key: (String, String, String), entry: Arc<Entry>) {
        let Ok(mut entries) = self.entries.lock() else {
            return;
        };
        entries.retain(|_, e| {
            e.touched.elapsed() < Duration::from_secs(1800)
                && e.entry.created.elapsed() < Duration::from_secs(43200)
        });
        // A slow compact rebuild must not undo a more recent full resend.
        if entry.bytes > 2 * 1024 * 1024
            || entry.created.elapsed() >= Duration::from_secs(43_200)
            || entries
                .get(&key)
                .is_some_and(|old| old.entry.created > entry.created)
        {
            return;
        }
        entries.remove(&key);
        while entries.keys().filter(|k| k.0 == key.0).count() >= 4
            || entries
                .iter()
                .filter(|(k, _)| k.0 == key.0)
                .map(|(_, e)| e.entry.bytes)
                .sum::<usize>()
                + entry.bytes
                > 2 * 1024 * 1024
        {
            let oldest = entries
                .iter()
                .filter(|(k, _)| k.0 == key.0)
                .min_by_key(|(_, e)| e.touched)
                .map(|(k, _)| k.clone())
                .unwrap();
            entries.remove(&oldest);
        }
        while entries.len() >= 32
            || entries.values().map(|e| e.entry.bytes).sum::<usize>()
                + entry.bytes
                > 8 * 1024 * 1024
        {
            let Some(oldest) = entries
                .iter()
                .min_by_key(|(_, e)| e.touched)
                .map(|(k, _)| k.clone())
            else {
                return;
            };
            entries.remove(&oldest);
        }
        entries.insert(
            key,
            Cached {
                entry,
                touched: Instant::now(),
            },
        );
    }
}

fn reply(
    entry: &Entry,
    terms_key: &str,
    previous: Option<&str>,
) -> Json<Value> {
    Json(if previous == Some(entry.revision.as_str()) {
        json!({"revision":entry.revision,"termsKey":terms_key})
    } else {
        json!({
            "revision":entry.revision,
            "termsKey":terms_key,
            "labels":entry.labels
        })
    })
}

pub async fn coverage(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<CoverageBody>,
) -> ApiResult<Json<Value>> {
    coverage_at(s, user, body, savi_core::event::now_ms).await
}

async fn coverage_at(
    s: Arc<AppState>,
    user: String,
    mut body: CoverageBody,
    now: impl FnOnce() -> i64,
) -> ApiResult<Json<Value>> {
    if body.lang.len() > 32
        || body.previous.as_ref().is_some_and(|v| v.len() > 128)
        || body.terms_key.as_ref().is_some_and(|v| {
            v.len() != 64 || !v.bytes().all(|b| b.is_ascii_hexdigit())
        })
    {
        return Err(ApiError::bad_request("Invalid coverage identity"));
    }
    body.lang = crate::routes::base_lang(&body.lang);
    if s.analyzers.get(&body.lang).is_none() {
        return Err(ApiError::bad_request("Unsupported language"));
    }
    let (terms_key, supplied) = if let Some(terms) = body.terms {
        if terms.len() > 10_000
            || terms.iter().any(|t| {
                t.lemma.is_empty()
                    || t.lemma.len() > 1000
                    || t.surface.len() > 1000
            })
            || terms
                .iter()
                .map(|t| t.lemma.len() + t.surface.len())
                .sum::<usize>()
                > 500_000
        {
            return Err(ApiError::bad_request(
                "Coverage request exceeds limits",
            ));
        }
        let key = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(&body.lang, &terms)).unwrap())
        );
        if body.terms_key.as_ref().is_some_and(|v| *v != key) {
            return Err(ApiError::bad_request("termsKey does not match terms"));
        }
        (key, Some(Arc::new(terms)))
    } else {
        (
            body.terms_key.ok_or_else(|| {
                ApiError::bad_request("Supply terms or termsKey")
            })?,
            None,
        )
    };
    let key = (user.clone(), body.lang.clone(), terms_key.clone());
    let cached = s.coverage_cache.get(&key);
    // Refresh source identities first. Local writes invalidate and sibling
    // writes are bounded by the existing projection/evidence cache TTLs.
    if body.fresh {
        // Wait out any pre-edit fold. Its publication clears dirty flags.
        // Release the lock before projections runs its own single-flight.
        let lock = s.deck_cache.builder_lock(&user, &body.lang);
        let _building = lock.lock().await;
        s.deck_cache.mark_dirty(&user, &body.lang);
        s.deck_cache.invalidate_knowledge(&user);
        s.reading_evidence_cache.invalidate_user(&user);
    }
    let (terms, created) = match supplied
        .map(|terms| (terms, Instant::now()))
        .or_else(|| cached.as_ref().map(|e| (e.terms.clone(), e.created)))
    {
        Some(pair) => pair,
        None => {
            return Ok(Json(json!({"termsRequired":true,"termsKey":terms_key})))
        }
    };
    let evidence = ReadingKnowledge::evidence(&s, &user, &body.lang).await?;
    let projection = crate::routes::projections(&s, &user, &body.lang).await?;
    // Use one instant for both the cache identity and the labels.
    let current = evidence.current_at(&body.lang, now());
    let projection_id = (
        projection.folded_through_seq,
        projection.folded_rows,
        projection.max_occurred_at_ms,
        projection.knowledge_revision,
    );
    if let Some(entry) = cached.filter(|e| {
        e.projection == projection_id
            && e.evidence == evidence.revision
            && e.evidence_current == current
    }) {
        return Ok(reply(&entry, &terms_key, body.previous.as_deref()));
    }
    #[cfg(test)]
    s.coverage_cache
        .builds
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let knowledge =
        ReadingKnowledge::from_evidence(projection.clone(), &evidence, current);
    let labels: Vec<Label> = terms
        .iter()
        .map(|t| Label {
            bucket: if t.reportable {
                projection.aggs.get(&t.lemma).and_then(|a| a.bucket())
            } else {
                None
            },
            status: knowledge.status(&t.lemma, &t.surface, t.reportable),
        })
        .collect();
    let revision = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(&terms_key, &labels)).unwrap())
    );
    // Compact typed labels avoid per-token JSON object/tree allocations.
    // Account and global budgets include capacities plus conservative overhead.
    let bytes = terms
        .iter()
        .map(|t| t.lemma.capacity() + t.surface.capacity() + 32)
        .sum::<usize>()
        + terms.capacity() * std::mem::size_of::<Term>()
        + labels.capacity() * std::mem::size_of::<Label>()
        + 2048;
    let entry = Arc::new(Entry {
        terms,
        labels,
        revision,
        projection: projection_id,
        evidence: evidence.revision.clone(),
        evidence_current: current,
        created,
        bytes,
    });
    s.coverage_cache.put(key, entry.clone());
    Ok(reply(&entry, &terms_key, body.previous.as_deref()))
}

#[cfg(test)]
mod tests;
