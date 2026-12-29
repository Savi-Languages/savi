use super::*;

#[test]
fn engine_writes_only_inside_open_segments_and_reports_closes() {
    let dir = tempfile::tempdir().unwrap();
    let engine = AudioEngine::new();
    let closed: Arc<Mutex<Vec<(String, u64)>>> = Arc::default();
    let closed_in = closed.clone();
    let on_closed: SegmentClosed = Arc::new(move |id, bytes| {
        closed_in.lock().unwrap().push((id.to_string(), bytes))
    });

    engine
        .start(
            "cap1",
            Box::new(EndlessSource { running: false }),
            on_closed,
        )
        .unwrap();

    let s1 = dir.path().join("s1.wav");
    let out = engine.apply_ops(
        "cap1",
        1,
        [EngineOp::Begin {
            segment_id: "s1".into(),
            path: s1.clone(),
        }],
    );
    assert!(out.applied && out.recording);

    wait_for("s1.wav to grow", || {
        s1.exists() && std::fs::metadata(&s1).unwrap().len() > 44
    });

    // A new Begin implicitly closes s1 (self-healing lost segment-end).
    let s2 = dir.path().join("s2.wav");
    assert!(
        engine
            .apply_ops(
                "cap1",
                2,
                [EngineOp::Begin {
                    segment_id: "s2".into(),
                    path: s2.clone(),
                }],
            )
            .applied
    );
    wait_for("s1 close report", || !closed.lock().unwrap().is_empty());
    {
        let closed = closed.lock().unwrap();
        assert_eq!(closed[0].0, "s1");
        assert_eq!(closed[0].1, std::fs::metadata(&s1).unwrap().len());
        assert!(closed[0].1 > 44);
    }

    // End closes s2; further audio is dropped (no third file, no growth).
    assert!(engine.apply_ops("cap1", 3, [EngineOp::End]).applied);
    wait_for("s2 close report", || closed.lock().unwrap().len() == 2);
    let s2_size = std::fs::metadata(&s2).unwrap().len();
    std::thread::sleep(Duration::from_millis(60));
    assert_eq!(
        std::fs::metadata(&s2).unwrap().len(),
        s2_size,
        "no writes after End"
    );

    let (alive, source_app) = engine.status("cap1");
    assert!(alive);
    assert_eq!(source_app.as_deref(), Some("com.google.Chrome.helper"));

    engine.stop("cap1");
    assert_eq!(engine.status("cap1"), (false, None));
}

#[test]
fn stop_waits_for_the_segment_close_callback() {
    use std::sync::mpsc;

    let dir = tempfile::tempdir().unwrap();
    let engine = Arc::new(AudioEngine::new());
    let (entered, closing) = mpsc::channel();
    let (release, wait) = mpsc::channel();
    let wait = Mutex::new(wait);
    engine
        .start(
            "cap1",
            Box::new(EndlessSource { running: false }),
            Arc::new(move |_, _| {
                entered.send(()).unwrap();
                wait.lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(10))
                    .unwrap();
            }),
        )
        .unwrap();
    let path = dir.path().join("s0.wav");
    engine.apply_ops(
        "cap1",
        1,
        [EngineOp::Begin {
            segment_id: "s0".into(),
            path: path.clone(),
        }],
    );
    wait_for("audio", || {
        std::fs::metadata(&path).is_ok_and(|m| m.len() > 44)
    });
    let (done, stopped) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        engine.stop("cap1");
        done.send(()).unwrap();
    });
    closing.recv_timeout(Duration::from_secs(10)).unwrap();
    let early = stopped.recv_timeout(Duration::from_millis(200));
    release.send(()).unwrap();
    worker.join().unwrap();
    assert!(matches!(early, Err(mpsc::RecvTimeoutError::Timeout)));
}

#[test]
fn stale_seq_batches_are_dropped_whole() {
    let dir = tempfile::tempdir().unwrap();
    let engine = AudioEngine::new();
    engine
        .start(
            "cap1",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();

    assert!(engine.apply_ops("cap1", 5, [EngineOp::End]).applied);
    let replay = engine.apply_ops(
        "cap1",
        5,
        [EngineOp::Begin {
            segment_id: "sx".into(),
            path: dir.path().join("sx.wav"),
        }],
    );
    assert!(!replay.applied, "same seq must be dropped");
    assert_eq!(replay.last_seq, Some(5));
    assert!(!engine.apply_ops("cap1", 4, [EngineOp::End]).applied);
    assert!(engine.apply_ops("cap1", 6, [EngineOp::End]).applied);

    // Unknown capture id is not applied.
    let unknown = engine.apply_ops("other", 1, [EngineOp::End]);
    assert!(!unknown.applied);
    assert_eq!(unknown.last_seq, None);
    engine.stop("cap1");
}

/// Re-asserting the OPEN segment must not disturb it.
///
/// The client repeats its current segment every few seconds so a dropped
/// op cannot strand the recording — after a lost `segment-start` nothing
/// further is emitted until the next pause or seek, and one real episode
/// lost 20 contiguous minutes that way. Treating each keepalive as a fresh
/// start would close and truncate the wav on every repeat, shredding the
/// capture into 5-second files: a safety net that destroys what it guards.
#[test]
fn re_asserting_the_open_segment_is_a_no_op() {
    let dir = tempfile::tempdir().unwrap();
    let closed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = {
        let closed = closed.clone();
        Arc::new(move |id: &str, _bytes: u64| {
            closed.lock().unwrap().push(id.to_string())
        })
    };
    let engine = AudioEngine::new();
    engine
        .start("cap1", Box::new(EndlessSource { running: false }), sink)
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
    // Three keepalives for the same segment.
    assert!(begin(2, "s0").applied);
    assert!(begin(3, "s0").applied);
    assert!(begin(4, "s0").applied);
    wait_for("ops to drain", || engine.status("cap1").0);
    assert!(
        closed.lock().unwrap().is_empty(),
        "a keepalive must not close the segment"
    );

    // A genuinely DIFFERENT segment still implicitly closes the previous
    // one — that is how a lost segment-end self-heals.
    assert!(begin(5, "s1").applied);
    wait_for("s0 to close", || {
        closed.lock().unwrap().iter().any(|id| id == "s0")
    });
    engine.stop("cap1");
}

/// A keepalive for a liveness-closed segment must preserve its audio and
/// timing. The client needs a fresh segment at the current playhead.
#[test]
fn re_opening_a_closed_segment_keeps_the_audio_it_already_had() {
    let dir = tempfile::tempdir().unwrap();
    let closed: Arc<Mutex<Vec<(String, u64)>>> = Arc::default();
    let sink = {
        let closed = closed.clone();
        Arc::new(move |id: &str, b: u64| {
            closed.lock().unwrap().push((id.to_string(), b))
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

    let path = dir.path().join("s0.wav");
    let begin = |seq: u64| {
        engine.apply_ops(
            "cap1",
            seq,
            [EngineOp::Begin {
                segment_id: "s0".into(),
                path: path.clone(),
            }],
        )
    };
    assert!(begin(1).applied);
    assert!(begin(2).applied); // a keepalive — arms the liveness timeout

    // The client goes quiet long enough to be declared gone.
    wait_for("the abandoned segment to close", || {
        closed.lock().unwrap().iter().any(|(id, _)| id == "s0")
    });
    let recorded = std::fs::metadata(&path).unwrap().len();
    assert!(
        recorded > WAV_HEADER_BYTES,
        "the segment recorded something before closing"
    );

    // It was not gone after all: the next keepalive re-asserts s0. Give the
    // engine time to act on it — truncation showed up within a poll or two.
    assert!(begin(3).applied);
    std::thread::sleep(Duration::from_millis(120));

    assert!(
        std::fs::metadata(&path).unwrap().len() >= recorded,
        "re-opening s0 truncated it: {} bytes before, {} after",
        recorded,
        std::fs::metadata(&path).unwrap().len(),
    );
    engine.stop("cap1");
}

/// The retired set must survive a re-arm, or the truncation returns.
///
/// The watchdog stops the tap and the next op spawns a FRESH engine thread.
/// If the retired set went with the old thread, the client's next keepalive
/// for a segment closed before the watchdog would re-open it — and
/// `WavWriter::create` would truncate a wav that already holds audio, which
/// is exactly the bug the set exists to prevent. This is reachable: the
/// liveness close (client quiet) is followed by the watchdog 10 minutes
/// later if the client stays quiet, and then by ops when it returns.
#[test]
fn a_re_armed_engine_still_refuses_segments_the_old_one_closed() {
    let dir = tempfile::tempdir().unwrap();
    let engine = AudioEngine::new();
    let path = dir.path().join("s0.wav");
    let closed: Arc<Mutex<Vec<(String, u64)>>> = Arc::default();
    let sink = {
        let closed = closed.clone();
        Arc::new(move |id: &str, b: u64| {
            closed.lock().unwrap().push((id.to_string(), b))
        })
    };

    engine
        .start_with_watchdog(
            "cap1",
            Box::new(EndlessSource { running: false }),
            sink,
            Duration::from_millis(50),
        )
        .unwrap();
    assert!(
        engine
            .apply_ops(
                "cap1",
                1,
                [EngineOp::Begin {
                    segment_id: "s0".into(),
                    path: path.clone()
                }]
            )
            .applied
    );
    wait_for("s0 to record something", || {
        std::fs::metadata(&path)
            .map(|m| m.len() > WAV_HEADER_BYTES)
            .unwrap_or(false)
    });
    assert!(engine.apply_ops("cap1", 2, [EngineOp::End]).applied);
    // The close is asynchronous: read the size the ENGINE reported, not one
    // sampled while it was still writing.
    wait_for("s0 to close", || !closed.lock().unwrap().is_empty());
    let banked = closed.lock().unwrap()[0].1;
    let original_bytes = std::fs::read(&path).unwrap();
    assert_eq!(std::fs::metadata(&path).unwrap().len(), banked);

    // The watchdog stops the tap; the next op re-arms with a new thread.
    wait_for("watchdog to fire", || !engine.status("cap1").0);
    // A batch delayed after its status check cannot reserve files
    // or consume the sequence while the recorder is shut down.
    let mut prepared = false;
    let late = engine
        .try_apply_ops("cap1", 3, || {
            prepared = true;
            Ok([EngineOp::End])
        })
        .unwrap();
    assert!(!prepared);
    assert!(!late.applied);
    assert!(!late.recording);
    assert_eq!(late.last_seq, None);
    engine
        .start(
            "cap1",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();

    // A new profile starts at 1, learns the retained floor, and can
    // advance without resetting the engine or losing retired segments.
    let stale = engine.apply_ops("cap1", 1, []);
    assert!(!stale.applied);
    assert_eq!(stale.last_seq, Some(2));

    // A stale client re-asserts the segment the OLD thread closed.
    assert!(
        engine
            .apply_ops(
                "cap1",
                3,
                [EngineOp::Begin {
                    segment_id: "s0".into(),
                    path: path.clone()
                }]
            )
            .applied
    );
    std::thread::sleep(Duration::from_millis(120));
    assert_eq!(
        std::fs::metadata(&path).unwrap().len(),
        banked,
        "the re-armed engine forgot s0 was closed and truncated it"
    );
    assert_eq!(
        engine.open_segment("cap1"),
        None,
        "the refused segment is not open"
    );
    let fresh_path = dir.path().join("fresh.wav");
    let recovered = engine.apply_ops(
        "cap1",
        4,
        [EngineOp::Begin {
            segment_id: "fresh".into(),
            path: fresh_path.clone(),
        }],
    );
    assert!(recovered.applied);
    assert_eq!(recovered.last_seq, Some(4));
    wait_for("new profile to record fresh audio", || {
        std::fs::metadata(&fresh_path)
            .map(|m| m.len() > WAV_HEADER_BYTES)
            .unwrap_or(false)
    });
    engine.stop("cap1");
    assert_eq!(
        std::fs::read(&path).unwrap(),
        original_bytes,
        "banked audio must be byte-identical"
    );
}

/// The engine publishes what it is actually recording.
///
/// This is the client's only way to discover that the segment it keeps
/// re-asserting was closed underneath it — without it, nothing is recorded
/// again until the client's next pause or seek, which may be many minutes
/// of watching away.
#[test]
fn the_open_segment_is_published_for_the_client() {
    let dir = tempfile::tempdir().unwrap();
    let engine = AudioEngine::new();
    engine
        .start(
            "cap1",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();
    assert_eq!(
        engine.open_segment("cap1"),
        None,
        "nothing open before the first op"
    );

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
    wait_for("s0 to be published", || {
        engine.open_segment("cap1").as_deref() == Some("s0")
    });

    // A new segment replaces it; an end clears it.
    assert!(begin(2, "s1").applied);
    wait_for("s1 to be published", || {
        engine.open_segment("cap1").as_deref() == Some("s1")
    });
    assert!(engine.apply_ops("cap1", 3, [EngineOp::End]).applied);
    wait_for("the end to clear it", || {
        engine.open_segment("cap1").is_none()
    });

    // Another capture's id never sees this one's state.
    assert_eq!(engine.open_segment("other"), None);
    engine.stop("cap1");
}
