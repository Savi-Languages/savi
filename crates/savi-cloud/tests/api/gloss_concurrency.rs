use super::fixtures::{app, app_with_ai, post, send};
use super::*;

/// A transport that records how many translate calls are in flight at once.
struct ConcurrencyProbe {
    in_flight: std::sync::atomic::AtomicUsize,
    max_in_flight: std::sync::atomic::AtomicUsize,
    calls: std::sync::atomic::AtomicUsize,
}

impl savi_cloud::ai::LlmTransport for ConcurrencyProbe {
    fn chat(
        &self,
        _p: &savi_cloud::ai::ChatProvider,
        _m: &[savi_cloud::ai::ChatMessage],
        _t: u32,
    ) -> Result<savi_cloud::ai::Completion, savi_cloud::ai::LlmError> {
        Err(savi_cloud::ai::LlmError::Status(500, "probe".into()))
    }

    fn translate(
        &self,
        _key: &str,
        _url: &str,
        text: &str,
        _target: &str,
        _source: Option<&str>,
        _context: Option<&str>,
        _timeout: std::time::Duration,
    ) -> Result<savi_cloud::ai::DeeplResult, savi_cloud::ai::LlmError> {
        use std::sync::atomic::Ordering;
        self.calls.fetch_add(1, Ordering::SeqCst);
        let now = self.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
        self.max_in_flight.fetch_max(now, Ordering::SeqCst);
        // Long enough that serial execution could not overlap by accident.
        std::thread::sleep(std::time::Duration::from_millis(120));
        self.in_flight.fetch_sub(1, Ordering::SeqCst);
        Ok(savi_cloud::ai::DeeplResult {
            text: format!("<{text}>"),
            detected_source_lang: None,
        })
    }
}

/// A line's words are translated CONCURRENTLY.
///
/// The provider call blocks (`ureq`, with retries) and these used to run one
/// after another. That was survivable only because a practised learner skips
/// most words — with a full history, two or three survive the known-check.
///
/// A NEW language inverts it: nothing is known, so nothing is skipped and every
/// content word is pending. Ten-plus serial round trips per subtitle line
/// reliably passed the extension's 8s per-line budget, which aborts the fetch —
/// so French glossing appeared as an unbroken run of cancelled requests
/// (founder report, SV-33 dogfooding). Serialisation was the only cause; the
/// words are independent.
#[tokio::test]
async fn a_lines_words_are_translated_concurrently() {
    use std::sync::atomic::Ordering;

    let probe = Arc::new(ConcurrencyProbe {
        in_flight: Default::default(),
        max_in_flight: Default::default(),
        calls: Default::default(),
    });
    let app = app_with_ai(probe.clone());

    // Eight unknown French words: a fresh learner's line, where nothing is
    // skipped because nothing has ever been encountered.
    let words = vec![
        "sais", "passe", "aujourd", "ville", "maison", "livre", "route",
        "matin",
    ];
    let (status, body) = send(
        &app,
        post(
            "/v2/gloss",
            serde_json::json!({
                "lang": "fr", "glossLang": "en",
                "line": "Je ne sais pas ce qui se passe aujourd hui en ville \
                     maison livre route matin.",
                "words": words,
            }),
        ),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert!(
        probe.calls.load(Ordering::SeqCst) > 1,
        "several words needed translating: {body}"
    );
    assert!(
        probe.max_in_flight.load(Ordering::SeqCst) > 1,
        "translations must overlap; saw a peak of {} in flight, i.e. serial",
        probe.max_in_flight.load(Ordering::SeqCst)
    );
    // …but bounded, so a long line cannot open a connection per word.
    assert!(
        probe.max_in_flight.load(Ordering::SeqCst) <= 6,
        "concurrency stays within the cap, saw {}",
        probe.max_in_flight.load(Ordering::SeqCst)
    );
}
