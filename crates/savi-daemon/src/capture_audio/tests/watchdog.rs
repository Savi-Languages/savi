use super::*;

/// A client that never sent a keepalive must still lose an abandoned
/// segment. It used to be exempt, and that exemption was the bug: the
/// liveness timeout is the only thing that can set `open` back to `None`,
/// the watchdog only fires while `open.is_none()`, and the tap refreshes
/// `last_activity` forever — so the capture never died and the single tap
/// stayed wedged until the daemon restarted.
#[test]
fn an_unproven_client_still_loses_its_abandoned_segment() {
    let dir = tempfile::tempdir().unwrap();
    let closed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = {
        let closed = closed.clone();
        Arc::new(move |id: &str, _b: u64| {
            closed.lock().unwrap().push(id.to_string())
        })
    };
    let engine = AudioEngine::new();
    engine
        .start_with_timeouts(
            "cap1",
            Box::new(EndlessSource { running: false }),
            sink,
            // The watchdog must comfortably outlast the time it takes the
            // engine thread to pick up the Begin below. Too tight and a
            // loaded CI runner retires the capture BEFORE the segment ever
            // opens, and then nothing closes and the wait below hangs to
            // its full timeout — a flake that looks nothing like its cause.
            Duration::from_secs(2),
            Duration::from_millis(50),
            Duration::from_secs(60),
        )
        .unwrap();
    // ONE segment-start and then silence — never repeated, so the
    // keepalive protocol is never proven.
    engine.apply_ops(
        "cap1",
        1,
        [EngineOp::Begin {
            segment_id: "s0".into(),
            path: dir.path().join("s0.wav"),
        }],
    );
    wait_for("the abandoned segment to close", || {
        !closed.lock().unwrap().is_empty()
    });
    // The CONSEQUENCE is the point: with nothing open the watchdog can
    // finally fire, the tap is released, and the next capture can have it.
    // Previously this never happened, so one stray preview wedged the
    // daemon until restart.
    wait_for("the watchdog to retire the capture", || {
        !engine.status("cap1").0
    });
    engine
        .start(
            "next",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .expect("the tap is free again");
    engine.stop("next");
}

#[test]
fn watchdog_stops_the_tap_when_nothing_is_open() {
    let engine = AudioEngine::new();
    engine
        .start_with_watchdog(
            "cap1",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
            Duration::from_millis(50),
        )
        .unwrap();
    wait_for("watchdog to fire", || !engine.status("cap1").0);
    // A fresh start re-arms the same capture.
    engine
        .start(
            "cap1",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();
    assert!(engine.status("cap1").0);
    engine.stop("cap1");
}

#[test]
fn capture_replacement_waits_for_watchdog_to_release_focus() {
    use std::sync::mpsc;

    struct FocusSource {
        focus: Arc<AtomicBool>,
        stopping: Option<(mpsc::Sender<()>, mpsc::Receiver<()>)>,
        started: Option<mpsc::Sender<()>>,
    }
    impl CaptureSource for FocusSource {
        fn name(&self) -> &'static str {
            "focus test"
        }
        fn start(&mut self) -> Result<(), CaptureError> {
            self.focus.store(true, Ordering::Relaxed);
            if let Some(started) = self.started.take() {
                started.send(()).unwrap();
            }
            Ok(())
        }
        fn stop(&mut self) {
            if let Some((stopping, resume)) = self.stopping.take() {
                stopping.send(()).unwrap();
                resume.recv_timeout(Duration::from_secs(5)).unwrap();
            }
            self.focus.store(false, Ordering::Relaxed);
        }
        fn poll_chunk(&mut self) -> Option<AudioChunk> {
            self.focus.load(Ordering::Relaxed).then(|| AudioChunk {
                samples: vec![0.25; 100],
                sample_rate_hz: 16_000,
                source_app: None,
                captured_at_ms: 0,
            })
        }
    }

    let (stopping, waiting) = mpsc::channel();
    let (release, resume) = mpsc::channel();
    let (started, replacement_started) = mpsc::channel();
    let engine = Arc::new(AudioEngine::new());
    let focus = Arc::new(AtomicBool::new(false));
    engine
        .start_with_watchdog(
            "cap1",
            Box::new(FocusSource {
                focus: focus.clone(),
                stopping: Some((stopping, resume)),
                started: None,
            }),
            Arc::new(|_, _| {}),
            Duration::from_millis(20),
        )
        .unwrap();
    waiting.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(!engine.status("cap1").0);
    let replacer = engine.clone();
    let replacement = std::thread::spawn(move || {
        replacer
            .start(
                "cap1",
                Box::new(FocusSource {
                    focus,
                    stopping: None,
                    started: Some(started),
                }),
                Arc::new(|_, _| {}),
            )
            .unwrap();
    });
    let early = replacement_started.recv_timeout(Duration::from_millis(100));
    release.send(()).unwrap();
    replacement.join().unwrap();
    assert!(
        early.is_err(),
        "replacement started before focus was released"
    );
    replacement_started
        .recv_timeout(Duration::from_secs(5))
        .unwrap();

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("new.wav");
    assert!(
        engine
            .apply_ops(
                "cap1",
                1,
                [EngineOp::Begin {
                    segment_id: "new".into(),
                    path: path.clone(),
                }]
            )
            .applied
    );
    wait_for("replacement to record after focus handoff", || {
        path.metadata()
            .is_ok_and(|meta| meta.len() > WAV_HEADER_BYTES)
    });
    engine.stop("cap1");
}

/// An abandoned segment is closed instead of recorded into forever.
///
/// Once the client has shown it sends keepalives, silence means it is
/// gone — the tab closed, the extension reloaded, the page navigated away.
/// The tap keeps delivering samples regardless, and every one of those
/// minutes would be claimed as covered audio by
/// `media_start + audio_ms * rate`.
#[test]
fn an_abandoned_segment_is_closed_once_the_client_goes_quiet() {
    let dir = tempfile::tempdir().unwrap();
    let closed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = {
        let closed = closed.clone();
        Arc::new(move |id: &str, _b: u64| {
            closed.lock().unwrap().push(id.to_string())
        })
    };
    let engine = AudioEngine::new();
    engine
        .start_with_timeouts(
            "cap1",
            Box::new(EndlessSource { running: false }),
            sink,
            Duration::from_secs(600),
            Duration::from_millis(80),
            Duration::from_secs(60),
        )
        .unwrap();

    let begin = |seq: u64, id: &str| {
        engine.apply_ops(
            "cap1",
            seq,
            [EngineOp::Begin {
                segment_id: id.into(),
                path: dir.path().join(format!("{id}.wav")),
            }],
        )
    };
    assert!(begin(1, "s0").applied);
    // A keepalive: this is what proves the client speaks the protocol.
    assert!(begin(2, "s0").applied);

    wait_for("the abandoned segment to close", || {
        closed.lock().unwrap().iter().any(|id| id == "s0")
    });
    engine.stop("cap1");
}

/// A client that never sends keepalives keeps its OLD behaviour.
///
/// Version skew is real: an older extension paired with a newer daemon
/// would otherwise have every capture chopped a minute in, which is far
/// worse than the problem being solved.
///
/// It is a GRACE PERIOD, though, not an exemption. Exempting such a client
/// outright left its segment permanently open, and since the watchdog only
/// fires while nothing is open, the capture itself became immortal and held
/// the single tap until the daemon restarted.
#[test]
fn a_client_that_never_keepalives_gets_a_grace_period_not_an_exemption() {
    let dir = tempfile::tempdir().unwrap();
    let closed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = {
        let closed = closed.clone();
        Arc::new(move |id: &str, _b: u64| {
            closed.lock().unwrap().push(id.to_string())
        })
    };
    let engine = AudioEngine::new();
    engine
        .start_with_timeouts(
            "cap1",
            Box::new(EndlessSource { running: false }),
            sink,
            Duration::from_secs(600),
            // 100ms liveness → a 1000ms grace, and the sleep below sits at
            // 300ms: comfortably PAST the ordinary window (so the assertion
            // means something) and comfortably SHORT of the grace (so a
            // descheduled CI runner overshooting its sleep does not close
            // the segment and fail a test about it staying open). Margins
            // of ~3x either way; a 2x margin flaked.
            Duration::from_millis(100),
            Duration::from_secs(60),
        )
        .unwrap();
    // One start, never repeated — the pre-0.33.0 client shape.
    assert!(
        engine
            .apply_ops(
                "cap1",
                1,
                [EngineOp::Begin {
                    segment_id: "s0".into(),
                    path: dir.path().join("s0.wav")
                }],
            )
            .applied
    );

    // Well past the ordinary liveness window, and still recording: this is
    // the version-skew protection, and it must hold.
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        closed.lock().unwrap().is_empty(),
        "a client that never keepalives must not be chopped at the normal \
             liveness"
    );

    // But not forever. 100ms * 10 = 1000ms, so the grace expires and the
    // abandoned segment is closed like any other.
    wait_for("the grace period to expire", || {
        !closed.lock().unwrap().is_empty()
    });
    assert_eq!(closed.lock().unwrap().as_slice(), ["s0".to_string()]);
    engine.stop("cap1");
}
