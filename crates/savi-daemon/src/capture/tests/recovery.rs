use super::*;

#[test]
fn start_recreates_the_working_dir_when_resuming_a_deleted_session() {
    let tmp = tempfile::tempdir().unwrap();
    let mgr = CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: tmp.path().join(".capture"),
    };
    let id = mgr
        .start(
            "netflix:ep".into(),
            None,
            None,
            Some("T".into()),
            None,
            None,
            None,
        )
        .unwrap();
    let dir = tmp.path().join(".capture").join(&id);
    assert!(dir.exists());

    // Simulate a prior finish that removed the working dir but left the
    // session lingering in the in-memory map — the case that made a
    // restart fail with ENOENT on the next manifest write.
    std::fs::remove_dir_all(&dir).unwrap();
    assert!(!dir.exists());

    // Resuming must recreate the dir so the following writes succeed.
    mgr.start(
        "netflix:ep".into(),
        None,
        None,
        Some("T".into()),
        None,
        None,
        None,
    )
    .unwrap();
    assert!(dir.exists(), "resume must recreate the deleted working dir");
    mgr.set_subtitles(
        &id,
        "1\n00:00:01,000 --> 00:00:02,000\nx\n".into(),
        "srt".into(),
    )
    .expect("manifest write into the recreated dir must succeed");
}

#[test]
fn suspicious_condense_flags_the_s01e09_stub() {
    // 24 minutes watched, 3.45 seconds kept, zero lines — the real numbers
    // that shipped to the library without a word.
    let msg = suspicious_condense(24 * 60_000, 3_450, 0).expect("must flag");
    assert!(msg.contains("3.5s"), "says what was kept: {msg}");
    assert!(msg.contains("24.0 minutes"), "says what was watched: {msg}");
}

#[test]
fn suspicious_condense_flags_zero_lines_even_with_some_audio() {
    // Audio survived but no subtitle line did — still not an episode.
    assert!(suspicious_condense(20 * 60_000, 3 * 60_000, 0).is_some());
}

#[test]
fn suspicious_condense_accepts_normal_ratios() {
    // 40 min watched → 16 min of dialogue kept: a typical condense.
    assert!(suspicious_condense(40 * 60_000, 16 * 60_000, 512).is_none());
    // Sparse-dialogue content: 10% kept is fine.
    assert!(suspicious_condense(40 * 60_000, 4 * 60_000, 80).is_none());
}

#[test]
fn suspicious_condense_ignores_short_tastes() {
    // Two minutes sampled, little kept — every outcome is plausible; the
    // ratio test would only produce noise.
    assert!(suspicious_condense(2 * 60_000, 1_000, 0).is_none());
}

#[test]
fn reload_skips_a_working_dir_whose_finish_failed() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join(".capture");
    let mgr = CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: root.clone(),
    };
    // Two on-disk sessions; one's finish failed. Only the healthy one may
    // come back — resurrecting the failed one is the retry-forever loop
    // that produced six identical silent takes from one dead session.
    let failed = mgr
        .start("dead-ep".into(), None, None, None, None, None, None)
        .unwrap();
    let healthy = mgr
        .start("live-ep".into(), None, None, None, None, None, None)
        .unwrap();
    let claimed = mgr.take(&failed).unwrap();
    record_finish_failure(
        &mgr,
        &failed,
        claimed.segment_generation,
        "condense: nothing audible was captured",
    );

    let reborn = CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: root.clone(),
    };
    reborn.reload().unwrap();
    assert!(
        reborn.take(&healthy).is_ok(),
        "healthy session must be recovered"
    );
    assert!(
        reborn.take(&failed).is_err(),
        "failed session must stay dormant"
    );
}

#[test]
fn capture_legacy_chunk_cannot_append_to_a_restarted_wav() {
    let tmp = tempfile::tempdir().unwrap();
    let manager = CaptureManager::new(tmp.path());
    let id = manager
        .start("chunk-and-tap".into(), None, None, None, None, None, None)
        .unwrap();
    manager
        .append_chunk(&id, "s0", 0, 1.0, b"old-webm")
        .unwrap();
    let dir = manager.root().join(&id);
    assert_eq!(std::fs::read(dir.join("s0.webm")).unwrap(), b"old-webm");

    manager
        .start_scoped(
            "chunk-and-tap".into(),
            None,
            None,
            None,
            None,
            Some(true),
            None,
            None,
            Some("new-generation".into()),
        )
        .unwrap();
    let (key, wav) =
        manager.begin_local_segment(&id, "s0", 12000, 1.0).unwrap();
    let mut writer =
        crate::capture_audio::WavWriter::create(&wav, 16000).unwrap();
    writer.append(&[0.25; 400]).unwrap();
    manager
        .finish_local_segment(&id, &key, writer.finalize().unwrap())
        .unwrap();
    let manifest = dir.join(Manifest::FILE);
    let banked = std::fs::read(&wav).unwrap();
    let metadata = std::fs::read(&manifest).unwrap();

    assert!(matches!(
        manager.append_chunk(&id, "s0", 0, 1.0, b"delayed-webm"),
        Err(CaptureError::ChunkModeRequired)
    ));
    assert_eq!(std::fs::read(&wav).unwrap(), banked);
    assert_eq!(std::fs::read(&manifest).unwrap(), metadata);
}

#[test]
fn capture_reload_ignores_a_superseded_finish_failure() {
    let tmp = tempfile::tempdir().unwrap();
    let manager = manager_at(tmp.path());
    let start = || {
        manager
            .start("same-episode".into(), None, None, None, None, None, None)
            .unwrap()
    };
    let id = start();
    let (old, _old_permit) = manager
        .take_for_finish(&id, FinishRequest::Client(None), || {})
        .unwrap()
        .unwrap();
    start();

    let (key, wav) =
        manager.begin_local_segment(&id, "s0", 24000, 1.25).unwrap();
    let mut writer =
        crate::capture_audio::WavWriter::create(&wav, 16000).unwrap();
    writer.append(&[0.25; 400]).unwrap();
    let bytes = writer.finalize().unwrap();
    manager.finish_local_segment(&id, &key, bytes).unwrap();

    record_finish_failure(&manager, &id, old.segment_generation, "old error");
    let marker = wav.parent().unwrap().join(FINISH_FAILED_MARKER);
    assert!(!marker.exists());
    let (_new, _new_permit) = manager
        .take_for_finish(&id, FinishRequest::Client(None), || {})
        .unwrap()
        .unwrap();
    record_finish_failure(&manager, &id, old.segment_generation, "late error");
    assert!(!marker.exists());

    // Even if an old generation marker is left on disk, reload keys it
    // to the manifest it describes.
    write_finish_failure(
        wav.parent().unwrap(),
        old.segment_generation,
        "stale",
    );
    let reloaded = manager_at(tmp.path());
    reloaded.reload().unwrap();
    let recovered = reloaded.take(&id).unwrap();
    assert_ne!(recovered.segment_generation, old.segment_generation);
    assert_eq!(recovered.segments[0].path, wav);
    assert_eq!(recovered.segments[0].media_time_ms, 24000);
    assert_eq!(std::fs::metadata(wav).unwrap().len(), bytes);
}

#[test]
fn re_watching_clears_the_finish_failure_and_rearms_recovery() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join(".capture");
    let mgr = CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: root.clone(),
    };
    let id = mgr
        .start("ep1".into(), None, None, None, None, None, None)
        .unwrap();
    let dir = root.join(&id);
    let claimed = mgr.take(&id).unwrap();
    record_finish_failure(&mgr, &id, claimed.segment_generation, "disk full");
    let marker = dir.join(FINISH_FAILED_MARKER);
    assert!(marker.exists());
    assert!(
        std::fs::read_to_string(&marker)
            .unwrap()
            .contains("disk full"),
        "the marker should say why, for whoever opens the folder"
    );

    // …and the promised recovery — watching the episode again — resumes
    // the same working dir and re-arms both finishing and reload.
    mgr.start("ep1".into(), None, None, None, None, None, None)
        .unwrap();
    assert!(
        !marker.exists(),
        "a fresh start must clear the failure marker"
    );
    let reborn = CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: root.clone(),
    };
    reborn.reload().unwrap();
    assert!(
        reborn.take(&id).is_ok(),
        "cleared session must be recoverable again"
    );
}

#[test]
fn finishing_does_not_delete_a_directory_a_restarted_capture_reclaimed() {
    // The founder's log: "wav create failed … No such file or directory",
    // repeating, while the episode itself finished fine. Finishing spends
    // seconds in ffmpeg; the still-playing tab restarts the capture inside
    // that window, and the finish then deleted the NEW session's directory
    // out from under a live recorder.
    let tmp = tempfile::tempdir().unwrap();
    let mgr = CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: tmp.path().join(".capture"),
    };
    let id = mgr
        .start(
            "netflix:80220493".into(),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
    let dir = mgr.root().join(&id);

    let (old, permit) = mgr
        .take_for_finish(&id, FinishRequest::Client(None), || {})
        .unwrap()
        .unwrap();

    mgr.start(
        "netflix:80220493".into(),
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap();
    complete_finish(&mgr, &id, permit, Some(old.segment_generation));
    assert!(dir.join(Manifest::FILE).exists());
    let (_, path) = mgr.begin_local_segment(&id, "s0", 0, 1.0).unwrap();
    assert!(path.exists(), "the restart can open its first WAV");

    let (new, permit) = mgr
        .take_for_finish(&id, FinishRequest::Client(None), || {})
        .unwrap()
        .unwrap();
    complete_finish(&mgr, &id, permit, Some(new.segment_generation));
    assert!(!dir.exists(), "the completed restart can be reclaimed");
}

#[test]
fn capture_overlapping_finish_releases_reclaim_only_a_successful_manifest() {
    for (id, newer_first, newer_succeeded) in [
        ("queued-older-first", false, true),
        ("queued-newer-first", true, true),
        ("queued-newer-failed", false, false),
        ("queued-failure-released-first", true, false),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let manager = CaptureManager::new(tmp.path());
        let start = || {
            manager
                .start(id.into(), None, None, None, None, None, None)
                .unwrap()
        };
        start();
        let take = || {
            manager
                .take_for_finish(id, FinishRequest::Client(None), || {})
                .unwrap()
                .unwrap()
        };
        let (old, old_permit) = take();
        start();
        let (new, new_permit) = take();
        let dir = new.dir.clone();
        let old = (old_permit, Some(old.segment_generation));
        let generation = new.segment_generation;
        let new = (new_permit, newer_succeeded.then_some(generation));
        let terminal_failure = !newer_succeeded && newer_first;
        if terminal_failure {
            record_finish_failure(
                &manager,
                id,
                generation,
                "new finish failed",
            );
        }
        let (first, last) = if newer_first { (new, old) } else { (old, new) };
        complete_finish(&manager, id, first.0, first.1);
        assert!(dir.exists(), "the overlapping finish still needs its files");
        complete_finish(&manager, id, last.0, last.1);
        assert_eq!(dir.exists(), !newer_succeeded, "{id}");
        if !newer_succeeded {
            assert!(dir.join(Manifest::FILE).exists());
            let reloaded = CaptureManager::new(tmp.path());
            reloaded.reload().unwrap();
            assert_eq!(reloaded.is_active(id), !terminal_failure);
        }
    }
}
