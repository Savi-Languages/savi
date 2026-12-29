use super::{
    ApiError, ApiResult, AppState, Arc, AuthUser, Deserialize, Deserializer,
    Json, Path, Progress, Query, ReadOptions, ReadingResponse, State,
    StatusCode,
};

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
