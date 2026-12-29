use super::*;

#[test]
fn failed_playback_registration_retries_cleanly_after_reload() {
    use crate::capture_audio::{AudioEngine, WireSegmentMeta, WireSegmentOp};

    let start = |id: &str, media_time_ms, rate| WireSegmentOp::Start {
        segment: WireSegmentMeta {
            segment_id: id.into(),
            media_time_ms,
            rate,
        },
    };
    for fail_manifest in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let manager = manager_at(tmp.path());
        let id = manager
            .start("batch".into(), None, None, None, None, None, None)
            .unwrap();
        let dir = manager.root.join(&id);
        let engine = AudioEngine::new();
        engine
            .start(
                &id,
                Box::new(crate::tap::FakeCaptureSource::new(3)),
                std::sync::Arc::new(|_, _| {}),
            )
            .unwrap();
        let submit = |ops: &[WireSegmentOp]| {
            engine.try_apply_ops(&id, 51, || manager.prepare_playback(&id, ops))
        };
        let mut batch = vec![start("s0", 10_000, 1.0)];
        let blocker = if fail_manifest {
            dir.join("manifest.json.tmp")
        } else {
            batch.push(start("s1", 20_000, 1.0));
            dir.join("s1.wav")
        };
        let path = dir.join(Manifest::FILE);
        let before = std::fs::read(&path).unwrap();
        std::fs::create_dir(&blocker).unwrap();
        assert!(submit(&batch).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert!(manager.sessions.lock().unwrap()[&id].segments.is_empty());
        std::fs::remove_dir(blocker).unwrap();

        let retry = submit(&[start("s0", 60_000, 1.5)]).unwrap();
        assert!(retry.applied);
        assert_eq!(retry.last_seq, Some(51));
        engine.stop(&id);
        let restarted = manager_at(tmp.path());
        restarted.reload().unwrap();
        let saved = restarted.take(&id).unwrap();
        assert_eq!(saved.segments.len(), 1);
        let seg = &saved.segments[0];
        assert_eq!((seg.media_time_ms, seg.rate), (60_000, 1.5));
    }
}

/// A restarted capture must not inherit the previous session's media times.
///
/// The extension builds a fresh `Segmenter` on every `start()`, and its ids
/// restart at `s0`. The daemon keys sessions by a DETERMINISTIC captureId,
/// so re-entering an episode resumes the same session — manifest and all —
/// and `begin_local_segment` is idempotent on `segmentId`, returning the
/// existing entry with the media time the FIRST session gave it.
///
/// So session 2's `s0` gets session 1's wav path (overwriting its audio,
/// since `WavWriter::create` truncates) while keeping session 1's
/// `mediaTimeMs`. The take then files session-2 audio under first-session
/// timestamps: the minutes actually watched land nowhere, and the minutes
/// already covered are claimed twice with the wrong sound.
#[test]
fn a_restarted_capture_does_not_inherit_the_previous_sessions_media_times() {
    let tmp = tempfile::tempdir().unwrap();
    let mgr = manager_at(tmp.path());

    // Session 1: the opening of the episode.
    let id = mgr
        .start(
            "netflix:ep".into(),
            None,
            None,
            None,
            None,
            Some(true),
            None,
        )
        .unwrap();
    let (first_key, first_path) =
        mgr.begin_local_segment(&id, "s0", 0, 1.0).unwrap();
    assert_eq!(
        first_key, "s0",
        "a fresh capture keeps the client's ids verbatim"
    );
    // It finishes when the user backs out. The working dir survives,
    // because the extension restarted the capture while the (slow) finish
    // was still running — see `complete_finish`.
    let _ = mgr.take(&id).unwrap();

    // Session 2: re-entering resumes the SAME capture, and the extension's
    // segment numbering has restarted — so this `s0` is a different
    // segment, 18:42 into the episode.
    let id2 = mgr
        .start(
            "netflix:ep".into(),
            None,
            None,
            None,
            None,
            Some(true),
            None,
        )
        .unwrap();
    assert_eq!(
        id2, id,
        "the captureId is deterministic, so the session resumes"
    );
    let (second_key, second_path) =
        mgr.begin_local_segment(&id2, "s0", 1_122_000, 1.0).unwrap();
    assert_ne!(
        second_key, first_key,
        "the resumed run's ids are namespaced apart"
    );
    assert_ne!(
        second_path, first_path,
        "session 2's segment must not write into session 1's wav — that \
             truncates it away"
    );
    // The client still calls it `s0`, and must be told so —
    // `playback-state` reports the open segment back and the client
    // compares ids.
    assert_eq!(mgr.client_segment_id(&id2, &second_key), "s0");

    let session = mgr.take(&id2).unwrap();
    let new = session
        .segments
        .iter()
        .find(|s| s.segment_id == second_key)
        .unwrap();
    assert_eq!(
        new.media_time_ms, 1_122_000,
        "the segment must carry the media time it was actually recorded \
         at, not the \
         previous session's; otherwise this audio is filed under the wrong \
          minutes"
    );
    // Session 1's segment is still there, still pointing at its own audio.
    let old = session
        .segments
        .iter()
        .find(|s| s.segment_id == first_key)
        .unwrap();
    assert_eq!(old.media_time_ms, 0);
    assert_eq!(old.path, first_path);
}

#[test]
fn manifest_round_trips_through_a_fresh_manager_reload() {
    let tmp = tempfile::tempdir().unwrap();
    let id = {
        let mgr = manager_at(tmp.path());
        let id = mgr
            .start(
                "netflix:80057281".into(),
                Some("Stranger Things".into()),
                Some("netflix:80057281-show".into()),
                Some("Chapter One".into()),
                Some("ja".into()),
                None,
                None,
            )
            .unwrap();
        mgr.append_chunk(&id, "seg0", 0, 1.0, b"abc").unwrap();
        // append: bytes accumulate
        mgr.append_chunk(&id, "seg0", 0, 1.0, b"def").unwrap();
        mgr.append_chunk(&id, "seg1", 5_000, 1.25, b"xyz").unwrap();
        mgr.set_subtitles(
            &id,
            "1\n00:00:00,000 --> 00:00:01,000\nhola\n".into(),
            "srt".into(),
        )
        .unwrap();
        id
    };
    // captureId is deterministic from the episode id.
    assert_eq!(id, "netflix_80057281");

    // A brand-new manager on the same root recovers the session purely
    // from disk (the original manager is dropped, sessions map gone).
    let recovered = manager_at(tmp.path());
    recovered.reload().unwrap();
    let session = recovered.take(&id).unwrap();

    assert_eq!(session.episode_id, "netflix:80057281");
    assert_eq!(session.show.as_deref(), Some("Stranger Things"));
    assert_eq!(session.title.as_deref(), Some("Chapter One"));
    assert_eq!(session.lang.as_deref(), Some("ja"));
    assert_eq!(
        session.subtitles,
        Some((
            "1\n00:00:00,000 --> 00:00:01,000\nhola\n".into(),
            "srt".into()
        ))
    );
    assert_eq!(session.segments.len(), 2);
    let seg0 = &session.segments[0];
    assert_eq!(
        (
            seg0.segment_id.as_str(),
            seg0.media_time_ms,
            seg0.rate,
            seg0.bytes
        ),
        ("seg0", 0, 1.0, 6)
    );
    // Absolute path rebuilt under the working dir, bytes intact on disk.
    assert_eq!(seg0.path, session.dir.join("seg0.webm"));
    assert_eq!(std::fs::read(&seg0.path).unwrap(), b"abcdef");
    let seg1 = &session.segments[1];
    assert_eq!(
        (seg1.media_time_ms, seg1.rate, seg1.bytes),
        (5_000, 1.25, 3)
    );
}

#[test]
fn start_twice_with_same_episode_resumes_and_accumulates_segments() {
    let tmp = tempfile::tempdir().unwrap();
    let mgr = manager_at(tmp.path());

    let id1 = mgr
        .start(
            "netflix:42".into(),
            Some("Show".into()),
            None,
            Some("Ep".into()),
            None,
            None,
            None,
        )
        .unwrap();
    mgr.append_chunk(&id1, "seg0", 0, 1.0, b"first").unwrap();

    // Same episode again → same captureId, NOT a fresh session.
    let id2 = mgr
        .start(
            "netflix:42".into(),
            Some("Show".into()),
            None,
            Some("Ep".into()),
            None,
            None,
            None,
        )
        .unwrap();
    assert_eq!(id1, id2);
    mgr.append_chunk(&id2, "seg1", 10_000, 1.0, b"second")
        .unwrap();

    let session = mgr.take(&id1).unwrap();
    assert_eq!(session.segments.len(), 2, "resume appended, did not reset");
    assert_eq!(session.segments[0].segment_id, "seg0");
    // The resumed run's ids are namespaced by generation. The client
    // renumbers from scratch on every start, so taking its ids verbatim
    // would have made this second `seg1` collide with a first-run `seg1` —
    // inheriting its media time and truncating its audio.
    assert_eq!(session.segments[1].segment_id, "g1-seg1");
    assert_eq!(session.segments[1].media_time_ms, 10_000);
}

#[test]
fn resume_from_disk_keeps_appending_to_the_same_dir() {
    // Watch half "today" (manager A, then dropped), half "tomorrow"
    // (a fresh manager reloads from disk and the second start resumes
    // the SAME working dir — segments from both sessions coexist).
    let tmp = tempfile::tempdir().unwrap();
    let dir_today = {
        let mgr = manager_at(tmp.path());
        let id = mgr
            .start(
                "netflix:7".into(),
                Some("S".into()),
                None,
                Some("E".into()),
                None,
                None,
                None,
            )
            .unwrap();
        mgr.append_chunk(&id, "seg0", 0, 1.0, b"today").unwrap();
        // The manifest is now on disk; the manager (and its in-memory map)
        // goes out of scope at the end of this block, like a daemon exit.
        tmp.path().join(".capture").join("netflix_7")
    };

    let mgr_tomorrow = manager_at(tmp.path());
    let id = mgr_tomorrow
        .start(
            "netflix:7".into(),
            Some("S".into()),
            None,
            Some("E".into()),
            None,
            None,
            None,
        )
        .unwrap();
    mgr_tomorrow
        .append_chunk(&id, "seg1", 20_000, 1.0, b"tomorrow")
        .unwrap();

    let session = mgr_tomorrow.take(&id).unwrap();
    assert_eq!(session.dir, dir_today, "same working dir across sessions");
    assert_eq!(session.segments.len(), 2);
    assert_eq!(std::fs::read(&session.segments[0].path).unwrap(), b"today");
    assert_eq!(
        std::fs::read(&session.segments[1].path).unwrap(),
        b"tomorrow"
    );
}

/// An episode half-recorded by an OLDER daemon resumes safely.
///
/// Its `manifest.json` has no `segmentGeneration` (and no `audio` /
/// `browser`) at all. Those default to 0 / absent, so the existing segments
/// keep their verbatim ids — and the resume still bumps the generation, so
/// the second sitting cannot land on top of the first. That is the whole
/// point: the users who need this fix are the ones with a half-recorded
/// episode already on disk.
#[test]
fn a_manifest_from_before_generations_resumes_without_colliding() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join(".capture").join("netflix_old");
    std::fs::create_dir_all(&dir).unwrap();
    // Exactly what a pre-0.44.4 daemon wrote: no audio, no browser, no
    // segmentGeneration.
    std::fs::write(
        dir.join("manifest.json"),
        concat!(
            r#"{"#,
            "\n",
            r#"              "episodeId": "netflix:old","#,
            "\n",
            r#"              "captureId": "netflix_old","#,
            "\n",
            r#"              "show": "Old Show","#,
            "\n",
            r#"              "showId": null,"#,
            "\n",
            r#"              "title": "Ep","#,
            "\n",
            r#"              "lang": "es","#,
            "\n",
            r#"              "subtitles": null,"#,
            "\n",
            r#"              "segments": ["#,
            "\n",
            r#"                { "segmentId": "s0", "mediaTimeMs": 0, "#,
            r#""rate": 1.0, "bytes": 5, "file": "s0.wav" }"#,
            "\n",
            r#"              ]"#,
            "\n",
            r#"            }"#,
        ),
    )
    .unwrap();
    std::fs::write(dir.join("s0.wav"), b"first").unwrap();

    let mgr = manager_at(tmp.path());
    let id = mgr
        .start(
            "netflix:old".into(),
            None,
            None,
            None,
            None,
            Some(true),
            None,
        )
        .unwrap();

    // The second sitting's segmenter restarts at s0 — and must not land on
    // the first sitting's segment.
    let (key, path) =
        mgr.begin_local_segment(&id, "s0", 1_122_000, 1.0).unwrap();
    assert_eq!(key, "g1-s0", "the resume namespaced it");
    assert_eq!(
        mgr.client_segment_id(&id, &key),
        "s0",
        "…but the client still says s0"
    );

    let session = mgr.take(&id).unwrap();
    assert_eq!(session.segments.len(), 2);
    let old = session
        .segments
        .iter()
        .find(|s| s.segment_id == "s0")
        .unwrap();
    assert_eq!(old.media_time_ms, 0, "the old segment kept its stamp");
    assert_eq!(std::fs::read(&old.path).unwrap(), b"first", "and its audio");
    let new = session
        .segments
        .iter()
        .find(|s| s.segment_id == "g1-s0")
        .unwrap();
    assert_eq!(new.media_time_ms, 1_122_000);
    assert_ne!(new.path, old.path);
    assert_ne!(new.path, path.with_file_name("s0.wav"));
}
