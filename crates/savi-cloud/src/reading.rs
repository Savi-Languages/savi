//! Account-owned immutable reading documents and versioned mutable resume
//! state. Reading progress is not knowledge, an exposure, or a review rating.
use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Deserializer, Serialize};
use std::sync::Arc;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Word {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reading: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_ms: Option<i64>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceCue {
    pub index: u64,
    pub start_ms: i64,
    pub end_ms: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeSource {
    pub kind: String,
    pub episode_key: String,
    pub episode_id: String,
    pub capture_id: Option<String>,
    pub show_key: String,
    pub show_title: String,
    pub transcript_hash: String,
    pub sidecar_hash: String,
    pub audio_md5: Option<String>,
    pub adapter_version: u32,
    pub transcript_scope: String,
    pub audio_coverage: String,
}
impl EpisodeSource {
    fn valid(&self) -> bool {
        let hex = |s: &str, n| {
            s.len() == n
                && s.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        };
        self.kind == "episode"
            && self.adapter_version == 1
            && ["raw-track", "captured-only"]
                .contains(&self.transcript_scope.as_str())
            && ["complete", "partial", "none"]
                .contains(&self.audio_coverage.as_str())
            && [
                &self.episode_key,
                &self.episode_id,
                &self.show_key,
                &self.show_title,
            ]
            .iter()
            .all(|v| !v.is_empty() && v.len() <= 2048)
            && self.capture_id.as_ref().is_none_or(|v| v.len() <= 512)
            && hex(&self.transcript_hash, 64)
            && hex(&self.sidecar_hash, 64)
            && self.audio_md5.as_ref().is_none_or(|v| hex(v, 32))
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Ruby {
    pub word: String,
    pub reading: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sentence {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_cue: Option<SourceCue>,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub words: Vec<Word>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub furigana: Vec<Ruby>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Chapter {
    pub title: String,
    pub sentence: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<EpisodeSource>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub chapters: Vec<Chapter>,
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub author: String,
    pub lang: String,
    pub sentences: Vec<Sentence>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Progress {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_read_at_ms: Option<i64>,
    pub sentence: usize,
    pub audio_ms: i64,
    pub finished: bool,
    pub archived: bool,
    pub bookmarks: Vec<usize>,
    pub audio_file_id: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub document: Document,
    pub progress: Progress,
    pub version: i64,
    pub updated_at_ms: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<EpisodeSource>,
    #[serde(default)]
    pub preview: String,
    pub id: String,
    pub title: String,
    pub author: String,
    pub lang: String,
    pub sentence_count: usize,
    pub duration_ms: Option<i64>,
    pub progress: Progress,
    pub version: i64,
    pub updated_at_ms: i64,
}
impl Record {
    pub fn summary(&self) -> Summary {
        Summary {
            origin: self.document.origin.clone(),
            source: self.document.source.clone(),
            preview: self
                .document
                .sentences
                .get(self.progress.sentence)
                .map(|s| s.text.chars().take(240).collect())
                .unwrap_or_default(),
            id: self.document.id.clone(),
            title: self.document.title.clone(),
            author: self.document.author.clone(),
            lang: self.document.lang.clone(),
            sentence_count: self.document.sentences.len(),
            duration_ms: self
                .document
                .sentences
                .iter()
                .filter_map(|s| s.end_ms)
                .max(),
            progress: self.progress.clone(),
            version: self.version,
            updated_at_ms: self.updated_at_ms,
        }
    }
}
fn valid_time(start: Option<i64>, end: Option<i64>) -> bool {
    matches!((start, end), (None, None))
        || matches!(
            (start,end),
            (Some(s),Some(e)) if s>=0 && e>s && e<=604800000
        )
}
impl Document {
    pub fn validate(&self) -> Result<(), &'static str> {
        if uuid::Uuid::parse_str(&self.id).is_err()
            || self.title.trim().is_empty()
            || self.title.len() > 512
            || self.author.len() > 512
            || self.lang.is_empty()
            || self.lang.len() > 20
            || !self
                .lang
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return Err("Invalid reading identity, title or language");
        }
        if self.origin.as_ref().is_some_and(|s| s != "device-capture") {
            return Err("Invalid reading origin");
        }
        if self.source.as_ref().is_some_and(|s| !s.valid()) {
            return Err("Invalid episode reading source");
        }
        if self.sentences.is_empty() || self.sentences.len() > 50000 {
            return Err("A document needs 1–50,000 sentences");
        }
        if self.chapters.len() > 1000
            || self.chapters.iter().enumerate().any(|(i, c)| {
                c.title.trim().is_empty()
                    || c.title.len() > 512
                    || c.sentence >= self.sentences.len()
                    || (i > 0 && c.sentence <= self.chapters[i - 1].sentence)
            })
        {
            return Err("Invalid chapter boundaries");
        }
        let mut chars = 0;
        let mut last_start = -1;
        for s in &self.sentences {
            if s.source_cue.as_ref().is_some_and(|c| {
                // This indexes the original track, independent of the size of
                // the imported excerpt. Its JavaScript client uses a Number.
                c.index > 9_007_199_254_740_991
                    || !valid_time(Some(c.start_ms), Some(c.end_ms))
            }) {
                return Err("Invalid source cue");
            }
            chars += s.text.chars().count();
            if s.text.trim().is_empty()
                || s.text.len() > 16000
                || !valid_time(s.start_ms, s.end_ms)
            {
                return Err("Invalid sentence text or timing");
            }
            if let Some(t) = s.start_ms {
                if t < last_start {
                    return Err("Sentence times must be ordered");
                }
                last_start = t;
            }
            if s.words.len() > 4000 || s.furigana.len() > 4000 {
                return Err("Too many reading annotations");
            }
            let mut cursor = 0;
            let mut word_start = -1;
            for w in &s.words {
                if w.text.is_empty()
                    || w.text.len() > 1024
                    || w.reading.as_ref().is_some_and(|r| r.len() > 1024)
                    || !valid_time(w.start_ms, w.end_ms)
                {
                    return Err("Invalid word annotation");
                }
                let Some(offset) = s.text[cursor..].find(&w.text) else {
                    return Err("Word text must occur in sentence order");
                };
                cursor += offset + w.text.len();
                if let (Some(a), Some(b)) = (w.start_ms, w.end_ms) {
                    if a < word_start
                        || s.start_ms.is_none_or(|v| a < v)
                        || s.end_ms.is_none_or(|v| b > v)
                    {
                        return Err("Word timing lies outside its sentence");
                    }
                    word_start = a;
                }
            }
            if s.furigana.iter().any(|r| {
                r.word.is_empty()
                    || r.reading.is_empty()
                    || r.word.len() > 1024
                    || r.reading.len() > 1024
                    || !s.text.contains(&r.word)
            }) {
                return Err("Invalid furigana");
            }
        }
        if chars > 2_000_000 {
            return Err("Document exceeds two million characters");
        }
        Ok(())
    }
}
pub async fn list(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<serde_json::Value>> {
    Ok(Json(serde_json::json!({
    "books":s.store.reading_list(&user).await?,
     "capabilities":["episode-reading-v1", "device-capture-reading-v1",
        "compact-progress-v1"]
    })))
}
#[derive(Default, Deserialize)]
pub struct ReadOptions {
    #[serde(default)]
    compact: bool,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum ReadingResponse {
    Full(Box<Record>),
    Checkpoint {
        progress: Progress,
        version: i64,
        #[serde(rename = "updatedAtMs")]
        updated_at_ms: i64,
    },
}

impl ReadingResponse {
    fn checkpoint(summary: Summary) -> Self {
        Self::Checkpoint {
            progress: summary.progress,
            version: summary.version,
            updated_at_ms: summary.updated_at_ms,
        }
    }
}

pub async fn get(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Query(options): Query<ReadOptions>,
) -> ApiResult<Json<ReadingResponse>> {
    let response = if options.compact {
        s.store
            .reading_summary(&user, &id)
            .await?
            .map(ReadingResponse::checkpoint)
    } else {
        s.store
            .reading_get(&user, &id)
            .await?
            .map(|r| ReadingResponse::Full(Box::new(r)))
    };
    response.map(Json).ok_or_else(|| {
        ApiError::new(StatusCode::NOT_FOUND, "Reading not found")
    })
}
pub async fn create(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(doc): Json<Document>,
) -> ApiResult<(StatusCode, Json<Record>)> {
    doc.validate().map_err(ApiError::bad_request)?;
    let proposed = Record {
        document: doc.clone(),
        progress: Progress::default(),
        version: 1,
        updated_at_ms: savi_core::event::now_ms(),
    };
    let (saved, created) = s.store.reading_create(&user, proposed).await?;
    if saved.document != doc {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "This document ID already has different content",
        ));
    }
    Ok((
        if created {
            StatusCode::CREATED
        } else {
            StatusCode::OK
        },
        Json(saved),
    ))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    pub expected_version: i64,
    progress: ProgressChanges,
}

// Omitted fields keep their saved values. Explicit false, zero, [], and a
// null audioFileId are edits, e.g. unlinking a book from its Drive audio.
#[derive(Default, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
struct ProgressChanges {
    started_at_ms: Option<i64>,
    last_read_at_ms: Option<i64>,
    #[serde(deserialize_with = "present")]
    sentence: Option<usize>,
    #[serde(deserialize_with = "present")]
    audio_ms: Option<i64>,
    #[serde(deserialize_with = "present")]
    finished: Option<bool>,
    #[serde(deserialize_with = "present")]
    archived: Option<bool>,
    #[serde(deserialize_with = "present")]
    bookmarks: Option<Vec<usize>>,
    #[serde(deserialize_with = "present")]
    audio_file_id: Option<Option<String>>,
}

fn present<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    input: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(input).map(Some)
}

impl ProgressChanges {
    fn apply(self, previous: Progress) -> ApiResult<Progress> {
        if self == Self::default() {
            return Err(ApiError::bad_request("No reading progress supplied"));
        }
        Ok(Progress {
            started_at_ms: self.started_at_ms.or(previous.started_at_ms),
            last_read_at_ms: self.last_read_at_ms.or(previous.last_read_at_ms),
            sentence: self.sentence.unwrap_or(previous.sentence),
            audio_ms: self.audio_ms.unwrap_or(previous.audio_ms),
            finished: self.finished.unwrap_or(previous.finished),
            archived: self.archived.unwrap_or(previous.archived),
            bookmarks: self.bookmarks.unwrap_or(previous.bookmarks),
            audio_file_id: self.audio_file_id.unwrap_or(previous.audio_file_id),
        })
    }
}
pub async fn update(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Query(options): Query<ReadOptions>,
    Json(body): Json<Update>,
) -> ApiResult<Json<ReadingResponse>> {
    let Some(old) = s.store.reading_summary(&user, &id).await? else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Reading not found"));
    };
    let p = body.progress.apply(old.progress.clone())?;
    if body.expected_version < 1
        || p.sentence >= old.sentence_count
        || p.audio_ms < 0
        || p.audio_ms > 604800000
        || [p.started_at_ms, p.last_read_at_ms]
            .into_iter()
            .flatten()
            .any(|t| !(0..=9_007_199_254_740_991).contains(&t))
        || p.bookmarks.len() > 5000
        || p.bookmarks.iter().any(|i| *i >= old.sentence_count)
        || p.audio_file_id.as_ref().is_some_and(|id| {
            id.is_empty()
                || id.len() > 200
                || !id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        })
    {
        return Err(ApiError::bad_request("Invalid reading progress"));
    }
    // Merge only onto the version the caller saw. The conditional write also
    // checks this version in case another device saves after the read above.
    if old.version != body.expected_version {
        return Err(progress_conflict());
    }
    let result = if options.compact {
        s.store
            .reading_checkpoint(&user, old, p)
            .await?
            .map(ReadingResponse::checkpoint)
    } else {
        s.store
            .reading_update(&user, &id, body.expected_version, p)
            .await?
            .map(|r| ReadingResponse::Full(Box::new(r)))
    };
    result.map(Json).ok_or_else(progress_conflict)
}

fn progress_conflict() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        "Progress changed on another device. Reload before saving.",
    )
}

#[derive(Deserialize)]
pub struct PageQuery {
    #[serde(default)]
    pub offset: usize,
    #[serde(default = "page_size")]
    pub count: usize,
}
fn page_size() -> usize {
    24
}
/// Bounded, read-only vocabulary evidence from the SAME Anki + Savi baseline.
pub async fn evidence(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    axum::extract::Query(q): axum::extract::Query<PageQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    if q.count == 0 || q.count > 50 {
        return Err(ApiError::bad_request("Choose 1–50 sentences"));
    }
    let record = s.store.reading_get(&user, &id).await?.ok_or_else(|| {
        ApiError::new(StatusCode::NOT_FOUND, "Reading not found")
    })?;
    let lang = &record.document.lang;
    let analyzer = s.analyzers.get(lang).ok_or_else(|| {
        ApiError::not_implemented("No analyzer for this language")
    })?;
    let projections = crate::routes::projections(&s, &user, lang).await?;
    let mature = savi_core::review::known_lemmas(
        &projections.deck,
        savi_core::review::Direction::Comprehension,
    );
    let snapshot = s
        .store
        .watch_context_get(&user, &format!("anki:{lang}"))
        .await?
        .map(|raw| {
            serde_json::from_str::<crate::watch_selection::KnowledgeSnapshot>(
                &raw,
            )
        })
        .transpose()
        .map_err(|_| ApiError::internal("Anki evidence needs refreshing"))?;
    let now = savi_core::event::now_ms();
    let baseline =
        crate::watch_selection::knowledge_baseline(&s, &user).await?;
    let result = tokio::task::spawn_blocking(move || {
        let entries = snapshot
            .as_ref()
            .filter(|v| {
                v.observed_at_ms <= now
                    && now - v.observed_at_ms <= 30 * 86400000
            })
            .map(|v| v.entries.as_slice())
            .unwrap_or(&[]);
        let mut anki = std::collections::HashMap::<&str, bool>::new();
        for entry in entries {
            let known =
                entry.reviewed && !entry.suspended && entry.interval_days >= 21;
            anki.entry(&entry.text)
                .and_modify(|v| *v |= known)
                .or_insert(known);
        }
        let mut rows = vec![];
        for (i, sentence) in record
            .document
            .sentences
            .iter()
            .enumerate()
            .skip(q.offset)
            .take(q.count)
        {
            let mut tokens = vec![];
            let mut cursor = 0;
            for t in analyzer.analyze(&sentence.text) {
                let Some(offset) = sentence.text[cursor..].find(&t.surface)
                else {
                    continue;
                };
                if offset > 0 {
                    let text = &sentence.text[cursor..cursor + offset];
                    tokens.push(serde_json::json!({ "text": text }));
                }
                cursor += offset + t.surface.len();
                let agg = projections.aggs.get(&t.lemma);
                let reviewed = projections
                    .deck
                    .cards
                    .get(&(
                        t.lemma.clone(),
                        savi_core::review::Direction::Comprehension,
                    ))
                    .is_some_and(|c| c.senses.values().any(|v| v.reviews > 0));
                let matching =
                    [anki.get(t.lemma.as_str()), anki.get(t.surface.as_str())];
                let known = matching.iter().any(|e| e.is_some_and(|v| *v))
                    || agg.and_then(|a| a.bucket())
                        == Some(savi_core::vocab::Bucket::Known)
                    || (mature.contains(&t.lemma) && reviewed);
                let status = if known {
                    "known"
                } else if reviewed || matching.iter().any(|e| e.is_some()) {
                    "studied"
                } else if agg.is_some() {
                    "encountered"
                } else if baseline == "recorded_history_complete" {
                    "new_to_baseline"
                } else {
                    "no_evidence"
                };
                tokens.push(serde_json::json!({
                    "text":t.surface,
                    "lemma":t.lemma,
                    "reading":t.reading,
                    "status":status,
                    "reportable":t.is_reportable()
                }));
            }
            if cursor < sentence.text.len() {
                let text = &sentence.text[cursor..];
                tokens.push(serde_json::json!({ "text": text }));
            }
            rows.push(serde_json::json!({"index":i,"tokens":tokens}));
        }
        serde_json::json!({
            "sentences":rows,
            "baseline":baseline,
            "ankiObservedAtMs":snapshot.map(|s|s.observed_at_ms)
        })
    })
    .await
    .map_err(|_| ApiError::internal("Reading analysis failed"))?;
    Ok(Json(result))
}
