use std::time::{SystemTime, UNIX_EPOCH};

/// An append-only learning event. Immutable once created; corrections are new
/// events. The client-generated UUID makes cloud sync idempotent.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LearningEvent {
    pub id: String,
    /// "heard" for now; becomes an enum as event kinds grow.
    pub kind: String,
    pub source_app: Option<String>,
    pub lang: Option<String>,
    /// What the user heard (post-transcription text, never raw audio).
    pub text: String,
    pub heard_at_ms: i64,
    pub created_at_ms: i64,
}

impl LearningEvent {
    pub fn new_heard(
        text: impl Into<String>,
        source_app: Option<String>,
    ) -> Self {
        let now = now_ms();
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            kind: "heard".into(),
            source_app,
            lang: None,
            text: text.into(),
            heard_at_ms: now,
            created_at_ms: now,
        }
    }
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock before unix epoch")
        .as_millis() as i64
}
