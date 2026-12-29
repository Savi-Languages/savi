use super::*;

#[test]
fn silent_capture_reconnects_and_requires_a_fresh_segment() {
    use std::sync::atomic::AtomicUsize;
    struct RecoveringSource {
        silent: Arc<AtomicBool>,
        recovered: Arc<AtomicUsize>,
    }
    impl CaptureSource for RecoveringSource {
        fn name(&self) -> &'static str {
            "recovering"
        }
        fn start(&mut self) -> Result<(), CaptureError> {
            Ok(())
        }
        fn stop(&mut self) {}
        fn recover(&mut self) -> Result<bool, CaptureError> {
            self.recovered.fetch_add(1, Ordering::SeqCst);
            Ok(true)
        }
        fn poll_chunk(&mut self) -> Option<AudioChunk> {
            Some(AudioChunk {
                samples: vec![
                    if !self.silent.load(Ordering::SeqCst)
                        || self.recovered.load(Ordering::SeqCst) > 0
                    {
                        0.25
                    } else {
                        0.0
                    };
                    1600
                ],
                sample_rate_hz: 1600,
                source_app: None,
                captured_at_ms: 0,
            })
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let recovered = Arc::new(AtomicUsize::new(0));
    let silent = Arc::new(AtomicBool::new(false));
    let engine = AudioEngine::new();
    engine
        .start(
            "cap1",
            Box::new(RecoveringSource {
                silent: silent.clone(),
                recovered: recovered.clone(),
            }),
            Arc::new(|_, _| {}),
        )
        .unwrap();
    let begin = |id: &str| EngineOp::Begin {
        segment_id: id.into(),
        path: dir.path().join(format!("{id}.wav")),
    };
    engine.apply_ops("cap1", 1, [begin("s0")]);
    wait_for("initial audio", || {
        std::fs::metadata(dir.path().join("s0.wav"))
            .is_ok_and(|m| m.len() > 1000)
    });
    silent.store(true, Ordering::SeqCst);
    let deadline = Instant::now() + Duration::from_secs(2);
    while recovered.load(Ordering::SeqCst) == 0 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    if recovered.load(Ordering::SeqCst) == 0 {
        engine.stop("cap1");
        panic!("sustained silence should rebuild the source");
    }
    wait_for("closed old segment", || {
        engine.open_segment("cap1").is_none()
    });
    let before = std::fs::read(dir.path().join("s0.wav")).unwrap();
    engine.apply_ops("cap1", 2, [begin("s0")]);
    std::thread::sleep(Duration::from_millis(30));
    assert!(
        engine.open_segment("cap1").is_none(),
        "late keepalive must not overwrite audio"
    );
    engine.apply_ops("cap1", 3, [begin("s1")]);
    wait_for("recovered audio", || {
        std::fs::metadata(dir.path().join("s1.wav"))
            .is_ok_and(|m| m.len() > 1000)
    });
    engine.stop("cap1");
    assert_eq!(std::fs::read(dir.path().join("s0.wav")).unwrap(), before);
    let wav = std::fs::read(dir.path().join("s1.wav")).unwrap();
    assert!(wav[44..]
        .chunks_exact(2)
        .any(|b| i16::from_le_bytes([b[0], b[1]]) > 100));
    assert_eq!(recovered.load(Ordering::SeqCst), 1);
}

/// A capture that records SILENCE tells somebody too.
///
/// A tap without the system-audio permission does not error — it delivers
/// perfectly-formed chunks of zeros. Writes succeed, the manifest records
/// real durations, coverage is claimed in full, and the extension shows
/// "recording". An episode of "La casa de las flores" was watched and lost
/// that way; the first sign of trouble was a dialog about SUBTITLES, after
/// the fact.
#[test]
fn a_capture_that_records_only_silence_raises_a_fault() {
    let dir = tempfile::tempdir().unwrap();
    let faults: Arc<Mutex<Vec<crate::CaptureFault>>> = Arc::default();
    let engine = AudioEngine::new();
    {
        let faults = faults.clone();
        engine
            .set_fault_sink(Arc::new(move |f| faults.lock().unwrap().push(f)));
    }
    engine
        .start(
            "cap1",
            Box::new(SilentSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();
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

    wait_for("the silent-capture fault", || {
        !faults.lock().unwrap().is_empty()
    });
    std::thread::sleep(Duration::from_millis(120));
    assert_eq!(faults.lock().unwrap().len(), 1, "one dead tap, one alert");
    let f = faults.lock().unwrap()[0].clone();
    assert!(
        f.detail.contains("no audio is reaching it"),
        "must say the recorder is getting nothing: {f:?}"
    );
    assert!(
        f.detail.contains("Screen & System Audio Recording"),
        "must name the actual remedy, not just the symptom: {f:?}"
    );
    engine.stop("cap1");
}

/// Real audio must never raise it — a working capture stays silent.
#[test]
fn a_capture_with_audio_raises_no_silence_fault() {
    let dir = tempfile::tempdir().unwrap();
    let faults: Arc<Mutex<Vec<crate::CaptureFault>>> = Arc::default();
    let engine = AudioEngine::new();
    {
        let faults = faults.clone();
        engine
            .set_fault_sink(Arc::new(move |f| faults.lock().unwrap().push(f)));
    }
    engine
        .start(
            "cap1",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();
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

    std::thread::sleep(Duration::from_millis(300));
    assert!(
        faults.lock().unwrap().is_empty(),
        "audible capture must not warn"
    );
    engine.stop("cap1");
}

/// A capture that cannot write TELLS somebody.
///
/// The founder's disk filled during a recording. The extension went on
/// showing "recording", the tap went on running, and every sample was
/// discarded — the only trace was one stderr line per audio chunk, in a
/// terminal nobody was watching. The episode was gone before anyone knew.
#[test]
fn a_capture_that_cannot_write_raises_a_fault() {
    let dir = tempfile::tempdir().unwrap();
    let faults: Arc<Mutex<Vec<crate::CaptureFault>>> = Arc::default();
    let engine = AudioEngine::new();
    {
        let faults = faults.clone();
        engine
            .set_fault_sink(Arc::new(move |f| faults.lock().unwrap().push(f)));
    }
    engine
        .start(
            "cap1",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        )
        .unwrap();

    // A path that cannot be created: its parent is a FILE, not a directory.
    // Stands in for the full disk — same shape, and reproducible.
    let blocker = dir.path().join("not-a-dir");
    std::fs::write(&blocker, b"x").unwrap();
    assert!(
        engine
            .apply_ops(
                "cap1",
                1,
                [EngineOp::Begin {
                    segment_id: "s0".into(),
                    path: blocker.join("s0.wav")
                }],
            )
            .applied
    );

    wait_for("the fault to be raised", || {
        !faults.lock().unwrap().is_empty()
    });
    std::thread::sleep(Duration::from_millis(120));
    // ONCE. The tap delivers continuously and the drain reads 64 chunks a
    // pass, so a per-chunk retry would raise this dozens of times a second
    // — and the sink is a modal dialog.
    assert_eq!(faults.lock().unwrap().len(), 1, "one failure, one alert");
    let f = faults.lock().unwrap()[0].clone();
    assert!(
        f.title.contains("can't record"),
        "title is for a person: {f:?}"
    );
    assert!(
        f.detail.contains("not being saved") || f.detail.contains("is not"),
        "the detail must say what it COST, not just what errored: {f:?}"
    );
    assert!(
        f.detail.contains("start the recording again"),
        "and what to do about it: {f:?}"
    );
    engine.stop("cap1");
}

/// The disk-full case says so, in words a person can act on.
#[test]
fn a_full_disk_is_named_as_a_full_disk() {
    // THIS platform's disk-full code: ENOSPC on unix, ERROR_DISK_FULL on
    // Windows. Hardcoding 28 asserted the unix answer on both and so failed
    // on Windows, where 28 is not "no space" at all — which would have made
    // a genuinely full disk during capture report the generic remedy.
    let full_code = if cfg!(windows) { 112 } else { 28 };
    let full = std::io::Error::from_raw_os_error(full_code);
    assert!(
        remedy_for(&full).contains("disk is full"),
        "{}",
        remedy_for(&full)
    );

    // The OTHER platform's code must NOT be treated as a full disk here —
    // that is the half of the cfg the single-code version could not check.
    let other =
        std::io::Error::from_raw_os_error(if cfg!(windows) { 28 } else { 112 });
    assert!(
        remedy_for(&other).contains("library folder"),
        "{}",
        remedy_for(&other)
    );

    // Anything else gets the generic remedy rather than a wrong diagnosis.
    let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
    assert!(
        remedy_for(&denied).contains("library folder"),
        "{}",
        remedy_for(&denied)
    );
}
