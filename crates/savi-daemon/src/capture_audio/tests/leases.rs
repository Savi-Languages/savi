use super::*;

/// An explicit `capture/start` outranks whatever holds the tap, however
/// recently that one spoke.
///
/// The reported case: a fresh daemon, a Netflix watch page opened directly,
/// and "another capture is recording audio" anyway. The holder was a
/// session restored from disk whose extension was still sending
/// keepalives — perfectly alive by the silence rule, and still not the
/// thing being watched. Waiting PREEMPT_AFTER for a client that keeps
/// talking means waiting forever.
#[test]
fn an_explicit_start_takes_the_tap_from_a_live_capture() {
    let engine = AudioEngine::new();
    engine
        .start(
            "stale",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();
    assert_eq!(engine.live_capture_id().as_deref(), Some("stale"));

    // The ordinary path still refuses — one tap, and a live capture is not
    // to be stolen by a background re-arm.
    assert!(engine
        .start(
            "episode",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {})
        )
        .is_err());

    // The deliberate one takes it.
    engine
        .start_taking_over(
            "episode",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .expect("an explicit start outranks the incumbent");
    assert_eq!(engine.live_capture_id().as_deref(), Some("episode"));
    assert!(
        !engine.status("stale").0,
        "the displaced capture is no longer live"
    );
    engine.stop("episode");
}

/// `status(id)` answers "is THIS one recording"; the re-arm path needs
/// "is ANYTHING recording", and conflating the two is what made every
/// stale session fight the live one on every keepalive.
#[test]
fn live_capture_id_distinguishes_idle_from_busy_elsewhere() {
    let engine = AudioEngine::new();
    assert_eq!(engine.live_capture_id(), None, "idle");

    engine
        .start(
            "cap1",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();
    assert_eq!(engine.live_capture_id().as_deref(), Some("cap1"));
    // The distinction the routes turn on: cap2 is not recording, but the
    // tap is NOT free either.
    assert!(!engine.status("cap2").0);
    assert!(engine.live_capture_id().is_some());

    engine.stop("cap1");
    assert_eq!(engine.live_capture_id(), None, "free again once it stops");
}

/// The user's real episode must not be refused in favour of a corpse — a
/// Netflix hover-preview that started a capture and vanished.
#[test]
fn an_abandoned_capture_hands_the_tap_to_the_next_one() {
    let engine = AudioEngine::new();
    engine
        .start_with_timeouts(
            "preview",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
            Duration::from_secs(600),
            Duration::from_secs(60),
            // Already past the preemption threshold the moment it starts.
            Duration::ZERO,
        )
        .unwrap();
    assert!(engine.status("preview").0, "the preview holds the tap");

    engine
        .start_with_timeouts(
            "episode",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
            Duration::from_secs(600),
            Duration::from_secs(60),
            Duration::ZERO,
        )
        .expect("an abandoned capture must yield the tap");
    assert!(engine.status("episode").0, "the episode is recording");
    assert!(
        !engine.status("preview").0,
        "the preview is no longer the live capture"
    );
    engine.stop("episode");
}

#[test]
fn one_recording_at_a_time_and_idempotent_restart() {
    let engine = AudioEngine::new();
    engine
        .start(
            "cap1",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();
    // Same capture → idempotent.
    engine
        .start(
            "cap1",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();
    // A different capture is rejected while cap1 is live.
    let err = engine.start(
        "cap2",
        Box::new(EndlessSource { running: false }),
        Arc::new(|_, _| {}),
    );
    assert!(err.is_err());
    engine.stop("cap1");
    // After stop, another capture can record.
    engine
        .start(
            "cap2",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();
    engine.stop("cap2");
}

#[test]
fn failed_source_start_propagates_and_leaves_engine_free() {
    let engine = AudioEngine::new();
    assert!(engine
        .start("cap1", Box::new(DeadSource), Arc::new(|_, _| {}))
        .is_err());
    // The failure did not claim the engine slot.
    engine
        .start(
            "cap1",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();
    engine.stop("cap1");
}
