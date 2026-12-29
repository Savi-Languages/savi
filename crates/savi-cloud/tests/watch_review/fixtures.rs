use super::*;

pub(super) fn app() -> axum::Router {
    app_with_ai(None)
}

pub(super) fn app_with_ai(
    ai: Option<Arc<savi_cloud::ai::AiState>>,
) -> axum::Router {
    app_with_store(Arc::new(InMemoryStore::default()), ai)
}

pub(super) fn app_with_store(
    store: Arc<dyn savi_cloud::store::Store>,
    ai: Option<Arc<savi_cloud::ai::AiState>>,
) -> axum::Router {
    build_router(Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai,
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    }))
}

pub(super) async fn req(
    a: &axum::Router,
    user: &str,
    method: &str,
    path: &str,
    b: serde_json::Value,
) -> (StatusCode, serde_json::Value) {
    let r = a
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header("authorization", user)
                .header("content-type", "application/json")
                .body(Body::from(b.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = r.status();
    let bytes = r.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or_default())
}

pub(super) fn item() -> serde_json::Value {
    serde_json::json!({"lang":"ja",
        "episodeId":"netflix:1",
        "show":"Show",
        "episodeTitle":"Episode 1",
        "lineStartMs":2000,
        "lineEndMs":4000,
        "lineText":"準備に手間取った",
        "focus":"手間取る",
        "meaning":"Took longer than expected",
        "reason":"Useful expression",
        "kind":"learn"})
}

/// Capture the real model input and return a bounded decision from that input.
#[derive(Default)]
pub(super) struct BaselineTutor(
    pub(super) std::sync::Mutex<Vec<serde_json::Value>>,
);

impl savi_cloud::ai::LlmTransport for BaselineTutor {
    fn chat(
        &self,
        _: &savi_cloud::ai::ChatProvider,
        messages: &[savi_cloud::ai::ChatMessage],
        _: u32,
    ) -> Result<savi_cloud::ai::Completion, savi_cloud::ai::LlmError> {
        let context: serde_json::Value =
            serde_json::from_str(&messages.last().unwrap().content).unwrap();
        let complete =
            context["knowledgeBaseline"] == "recorded_history_complete";
        self.0.lock().unwrap().push(context);
        let answer = if complete {
            serde_json::json!({
                "decision": "save",
                "category": "new_word",
                "focus": "手間取る",
                "quote": "手間取った",
                "meaning": "to take time or have trouble doing something",
                "reason": concat!(
                    "This useful verb has no prior matching study or ",
                    "encounter history in the chosen baseline"
                ),
                "novelty": "",
                "confidence": 0.95,
                "targetLemmas": ["手間取る"],
            })
        } else {
            serde_json::json!({"decision":"defer",
                "category":"uncertain",
                "focus":"",
                "quote":"",
                "meaning":"",
                "reason":"The learner's baseline is not declared complete",
                "novelty":"",
                "confidence":0.6,
                "targetLemmas":[]})
        };
        Ok(savi_cloud::ai::Completion {
            text: answer.to_string(),
            truncated: false,
            usage: None,
        })
    }
    fn translate(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: &str,
        _: Option<&str>,
        _: Option<&str>,
        _: std::time::Duration,
    ) -> Result<savi_cloud::ai::DeeplResult, savi_cloud::ai::LlmError> {
        unreachable!()
    }
}
