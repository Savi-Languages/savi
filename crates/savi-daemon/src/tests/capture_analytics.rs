use super::capture_fixtures::{
    codes, dead_tap_factory, event_recorder, send_subtitles,
    start_capture_expecting_audio,
};
use super::fixtures::{
    capture_test_env, capture_test_env_with_factory, post_json, send, test_env,
};
use super::*;

/// Which diagnostics are on by default.
///
/// The capture path prints one line per capture at each end (armed / stored)
/// and one per SEGMENT — a few dozen an episode. The per-segment line earns its
/// keep while you are proving audio works at all and is noise once it does, so
/// it sits behind an env switch while the once-per-capture bookends stay on.
///
/// The parsing is tested rather than the reader: the reader caches in a
/// `OnceLock`, so a process can only observe one value of the variable.
#[test]
fn verbose_diagnostics_are_off_unless_asked_for() {
    use crate::verbose_from_env;

    assert!(!verbose_from_env(None), "silent by default");
    assert!(
        !verbose_from_env(Some("")),
        "an empty value is not a request"
    );
    assert!(
        !verbose_from_env(Some("0")),
        "0 turns it off, the way a person expects"
    );
    assert!(!verbose_from_env(Some("false")), "so does false");

    assert!(verbose_from_env(Some("1")));
    assert!(verbose_from_env(Some("true")));
    // Anything else truthy: this is a developer switch, not a config schema —
    // failing closed on an unrecognised value would just look broken.
    assert!(verbose_from_env(Some("yes")));
}

/// The capture lifecycle reaches analytics, not just the terminal.
///
/// Arming the tap and storing an episode were `eprintln!` and nothing else —
/// stderr, which for anyone who launches Savi by double-clicking it goes
/// nowhere at all. Only WARNINGS had a path to PostHog, so the one question
/// the product most needs answered in aggregate — do captures actually
/// produce episodes? — had no data behind it.
#[tokio::test]
async fn the_capture_lifecycle_reaches_analytics() {
    let env = capture_test_env();
    let seen = event_recorder(&env);

    start_capture_expecting_audio(&env, "netflix:1").await;

    assert!(
        codes(&seen.lock().unwrap()).contains(&"capture_armed".to_string()),
        "arming the tap is the start of the funnel: {:?}",
        codes(&seen.lock().unwrap())
    );
}

/// A session that recorded nothing it was asked to record is the failure this
/// whole thread began with. It is now visible in the terminal; it has to be
/// countable too, or "how often does this happen?" stays unanswerable.
#[tokio::test]
async fn a_capture_that_stored_no_audio_reports_it_to_analytics() {
    let env = capture_test_env_with_factory(dead_tap_factory());
    let seen = event_recorder(&env);

    let capture_id = start_capture_expecting_audio(&env, "netflix:2").await;
    send_subtitles(&env, &capture_id).await;
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let events = seen.lock().unwrap();
    let stored = events
        .iter()
        .find(|e| e.code == "capture_stored_subtitles_only")
        .unwrap_or_else(|| {
            panic!("expected a subtitles-only event, got {:?}", codes(&events))
        });
    assert_eq!(
        stored
            .properties
            .get("audioRequested")
            .and_then(|v| v.as_bool()),
        Some(true),
        "and it must say audio was WANTED — that is what makes it a failure \
             rather than a mode"
    );
}

/// The privacy boundary, enforced by a test rather than by review.
///
/// This pipe leaves the device for a third party, and the doctrine is codes and
/// numbers only — never episode titles or anything describing what the learner
/// is studying (hard constraint #2; see packages/ui/src/lib/analytics.ts). The
/// stderr line for the same moment deliberately DOES name the episode, which is
/// exactly why the two must not be the same payload: shipping the log line
/// verbatim is the obvious implementation and the one that leaks.
#[tokio::test]
async fn analytics_events_never_carry_what_the_learner_is_watching() {
    let env = capture_test_env_with_factory(dead_tap_factory());
    let seen = event_recorder(&env);

    // A title no property could contain by coincidence.
    let episode = "Sesamstrasse Folge 2718 Zauberwort";
    let capture_id = start_capture_expecting_audio(&env, episode).await;
    send_subtitles(&env, &capture_id).await;
    send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;

    for event in seen.lock().unwrap().iter() {
        let payload = serde_json::to_string(&event.properties).unwrap();
        for leaked in ["Sesamstrasse", "Zauberwort", "2718"] {
            assert!(
                !payload.contains(leaked),
                "event {} leaked library content ({leaked}): {payload}",
                event.code
            );
        }
    }
}

/// Faults printed `CAPTURE FAULT` and popped a dialog, and reached analytics
/// not at all — so the most severe thing that can happen to a capture was the
/// least countable. They carry human text (titles, paths), so what travels is
/// a CODE.
#[tokio::test]
async fn faults_reach_analytics_as_a_code_not_as_their_message() {
    let env = test_env();
    let seen = event_recorder(&env);
    // Faults have two emitters — `report_fault` and the audio engine's own
    // `announce`, which never sees AppState — and the wrapper installed here
    // is where both converge. Raising the event there rather than in
    // `report_fault` is what makes it fire exactly when the USER is told, and
    // inherit the same rate limit: a full disk fails every write, so the
    // unlimited version would be tens of events a second.
    env.state.set_fault_sink(Arc::new(|_| {}));

    env.state.report_fault(crate::CaptureFault {
        code: "disk_full".into(),
        title: "Recording stopped".into(),
        detail: "No space left on /Users/someone/Library/…".into(),
    });

    let events = seen.lock().unwrap();
    let fault = events
        .iter()
        .find(|e| e.code == "capture_fault")
        .expect("faults are countable");
    assert_eq!(
        fault.properties.get("reason").and_then(|v| v.as_str()),
        Some("disk_full")
    );
    let payload = serde_json::to_string(&fault.properties).unwrap();
    assert!(!payload.contains("/Users/"), "never the path: {payload}");
    assert!(
        !payload.contains("No space left"),
        "never the human line: {payload}"
    );
}

/// The tap's failure text is for a person — it names devices, OS versions and
/// Core Audio internals — so what travels to analytics is a bucket. Same shape
/// as the UI's `clipFailureReason`, and for the same reason: `transport` vs
/// `no_index` is the distinction that took four rounds to work out by hand.
#[test]
fn tap_failures_are_classified_rather_than_forwarded() {
    use crate::capture_error_code;

    assert_eq!(
        capture_error_code(
            "Core Audio process taps need macOS 14.4+ (symbols not found)"
        ),
        "unsupported_os"
    );
    assert_eq!(capture_error_code("no tap on this OS"), "unsupported_os");
    assert_eq!(
        capture_error_code("no default output device"),
        "no_output_device"
    );
    assert_eq!(
        capture_error_code("the audio engine did not start within 10s"),
        "timeout"
    );
    assert_eq!(
        capture_error_code("CATapDescription alloc returned nil"),
        "core_audio"
    );
    assert_eq!(
        capture_error_code("the audio engine returned a null mix format"),
        "audio_engine"
    );
    // The bucket that earns its keep by GROWING: an unclassified reason is a
    // prompt to add a bucket, where free text would just be unqueryable.
    assert_eq!(capture_error_code("permission denied"), "other");
}
