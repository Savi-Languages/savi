use super::*;

#[test]
fn ambient_outbox_keeps_older_buffered_chunks_local() {
    let (state, _, tx, handle, _dir) =
        engine_fixture(vec![("es", "hola gato bonito")]);
    state.outbox.bind_since("test", "bob", 7_000);
    tx.send(chunk_event("player", tone(3.0, 16_000), 5_000))
        .unwrap();
    tx.send(chunk_event("player", silence(1.5, 16_000), 8_000))
        .unwrap();
    wait_until("local encounters", || {
        let store = state.store.lock().unwrap();
        store.outbox(None).pending_encounters(10).unwrap().len() == 3
    });
    handle.stop();
    let bob = state.outbox.ambient(9_000);
    let store = state.store.lock().unwrap();
    let outbox = store.outbox(bob.0.as_deref());
    assert!(outbox.pending_encounters(10).unwrap().is_empty());
}

#[test]
fn ambient_outbox_retains_the_owner_while_transcribing() {
    use crate::transcribe::{TranscribeError, Transcription};

    struct Switch(Arc<crate::AppState>);
    impl Transcriber for Switch {
        fn transcribe(
            &self,
            _: &[f32],
        ) -> Result<Transcription, TranscribeError> {
            self.0.outbox.bind("test", "bob");
            Ok(Transcription {
                lang: "es".into(),
                text: "hola gato bonito".into(),
            })
        }
    }

    let dir = tempfile::tempdir().unwrap();
    let state = test_state(dir.path());
    state.outbox.bind_since("test", "alice", now_ms() - 30_000);
    let alice = state.outbox.ambient(i64::MAX);
    let (tx, rx) = std::sync::mpsc::sync_channel(4);
    let handle = start_ambient_engine(
        state.clone(),
        Arc::new(Switch(state.clone())),
        rx,
    );
    let start = now_ms() - 10_000;
    tx.send(chunk_event("player", tone(5.0, 16_000), start))
        .unwrap();
    tx.send(chunk_event("player", silence(1.5, 16_000), start + 5_000))
        .unwrap();
    wait_until("transcription", || {
        state.store.lock().unwrap().encounters("es").unwrap().len() == 3
    });
    handle.stop();
    wait_until("flush", || {
        state
            .store
            .lock()
            .unwrap()
            .outbox(alice.0.as_deref())
            .pending_sessions(10)
            .unwrap()
            .len()
            == 1
    });
    let bob = state.outbox.ambient(i64::MAX);
    let store = state.store.lock().unwrap();
    let a = store.outbox(alice.0.as_deref());
    let b = store.outbox(bob.0.as_deref());
    assert_eq!(a.pending_encounters(10).unwrap().len(), 3);
    assert!(b.pending_encounters(10).unwrap().is_empty());
    assert!(b.pending_sessions(10).unwrap().is_empty());
}

#[test]
fn ambient_engine_writes_exposure_from_transcribed_speech() {
    let (state, _t, tx, handle, _dir) =
        engine_fixture(vec![("es", "hola gato bonito")]);

    tx.send(chunk_event("com.spotify.client", tone(3.0, 16_000), 5_000))
        .unwrap();
    tx.send(chunk_event(
        "com.spotify.client",
        silence(1.5, 16_000),
        8_000,
    ))
    .unwrap();

    wait_until("es encounters", || {
        state.store.lock().unwrap().encounters("es").unwrap().len() == 3
    });
    let encounters = state.store.lock().unwrap().encounters("es").unwrap();
    let surfaces: Vec<&str> =
        encounters.iter().map(|e| e.surface.as_str()).collect();
    assert_eq!(surfaces, vec!["hola", "gato", "bonito"]);
    for e in &encounters {
        assert_eq!(e.source.as_deref(), Some("ambient:com.spotify.client"));
        assert_eq!(e.occurred_at_ms, 5_000, "stamped at window start");
    }
    handle.stop();
}

#[test]
fn ambient_engine_writes_an_engagement_session_on_stop() {
    // The full loop for Rosetta-style listening: speech window → detected
    // language passes the analyzer gate → time lands in the outbox as an
    // `ambient` session, flushed by the worker when the engine stops.
    let (state, _t, tx, handle, _dir) =
        engine_fixture(vec![("es", "hola gato bonito")]);

    tx.send(chunk_event(
        "com.rosettastone.app",
        tone(3.0, 16_000),
        5_000,
    ))
    .unwrap();
    tx.send(chunk_event(
        "com.rosettastone.app",
        silence(1.5, 16_000),
        8_000,
    ))
    .unwrap();
    wait_until("es encounters", || {
        !state
            .store
            .lock()
            .unwrap()
            .encounters("es")
            .unwrap()
            .is_empty()
    });

    handle.stop();
    wait_until("ambient session", || {
        !state
            .store
            .lock()
            .unwrap()
            .outbox(None)
            .pending_sessions(10)
            .unwrap()
            .is_empty()
    });

    let sessions = state
        .store
        .lock()
        .unwrap()
        .outbox(None)
        .pending_sessions(10)
        .unwrap();
    assert_eq!(sessions.len(), 1);
    let s = &sessions[0];
    assert_eq!(s.kind, savi_core::engagement::ActivityKind::Ambient);
    assert_eq!(s.lang, "es");
    assert_eq!(s.source.as_deref(), Some("ambient:com.rosettastone.app"));
    assert_eq!(s.started_at_ms, 5_000, "stamped at the window start");
    assert!(s.engaged_ms > 0, "the speech itself is the credit");
    assert!(
        s.engaged_ms <= 3_500,
        "credit is the ~3s of speech, never the wall clock: {}",
        s.engaged_ms
    );
}

#[test]
fn ambient_engine_ignores_our_own_webview_but_keeps_another_apps() {
    // End to end, through the real gate and worker: the reviewer's TTS
    // (our webview, reporting the shared WebKit helper bundle id) must
    // produce no encounters and no session, while a DIFFERENT app's
    // webview audio under the very same bundle id is recorded normally.
    // Both halves matter — v0.40.4 got the first by sacrificing the
    // second.
    let (state, transcriber, tx, handle, _dir) =
        engine_fixture(vec![("es", "hola gato bonito")]);

    tx.send(owned_chunk_event(
        "com.apple.WebKit.GPU",
        ProcessOwner::SelfApp,
        tone(3.0, 16_000),
        5_000,
    ))
    .unwrap();
    tx.send(owned_chunk_event(
        "com.apple.WebKit.GPU",
        ProcessOwner::SelfApp,
        silence(1.5, 16_000),
        8_000,
    ))
    .unwrap();

    // Then the same audio from somebody else's webview.
    tx.send(owned_chunk_event(
        "com.apple.WebKit.GPU",
        ProcessOwner::Other,
        tone(3.0, 16_000),
        20_000,
    ))
    .unwrap();
    tx.send(owned_chunk_event(
        "com.apple.WebKit.GPU",
        ProcessOwner::Other,
        silence(1.5, 16_000),
        23_000,
    ))
    .unwrap();

    wait_until("es encounters", || {
        !state
            .store
            .lock()
            .unwrap()
            .encounters("es")
            .unwrap()
            .is_empty()
    });
    // The worker lands the open session when the engine stops.
    handle.stop();
    wait_until("ambient session", || {
        !state
            .store
            .lock()
            .unwrap()
            .outbox(None)
            .pending_sessions(10)
            .unwrap()
            .is_empty()
    });

    let encounters = state.store.lock().unwrap().encounters("es").unwrap();
    assert_eq!(
        encounters.len(),
        3,
        "only the other app's window is transcribed, once: {encounters:?}"
    );
    for e in &encounters {
        assert_eq!(
            e.occurred_at_ms, 20_000,
            "our own webview's window is not recorded"
        );
    }
    assert_eq!(
        transcriber.calls(),
        1,
        "our own audio never reaches whisper"
    );

    let sessions = state
        .store
        .lock()
        .unwrap()
        .outbox(None)
        .pending_sessions(10)
        .unwrap();
    assert_eq!(sessions.len(), 1, "one session, the other app's");
    assert_eq!(sessions[0].started_at_ms, 20_000);
}

#[test]
fn ambient_engine_drops_languages_without_an_analyzer() {
    let (state, transcriber, tx, handle, _dir) =
        engine_fixture(vec![("zz", "mystery words")]);

    tx.send(chunk_event("com.spotify.client", tone(3.0, 16_000), 0))
        .unwrap();
    tx.send(chunk_event(
        "com.spotify.client",
        silence(1.5, 16_000),
        3_000,
    ))
    .unwrap();

    wait_until("transcriber consulted", || transcriber.calls() >= 1);
    std::thread::sleep(Duration::from_millis(100));
    assert!(state
        .store
        .lock()
        .unwrap()
        .encounters("zz")
        .unwrap()
        .is_empty());
    handle.stop();
}

#[test]
fn pause_discards_partial_windows() {
    let (state, transcriber, tx, handle, _dir) =
        engine_fixture(vec![("es", "no debería salir")]);

    // Speech WITHOUT a closing gap, then a capture focus begins.
    tx.send(chunk_event("com.spotify.client", tone(3.0, 16_000), 0))
        .unwrap();
    tx.send(AmbientEvent::Paused).unwrap();
    // Post-resume silence: with the partial window discarded there is
    // nothing for this to close.
    tx.send(AmbientEvent::Resumed).unwrap();
    tx.send(chunk_event(
        "com.spotify.client",
        silence(1.5, 16_000),
        5_000,
    ))
    .unwrap();

    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(transcriber.calls(), 0, "partial window must not transcribe");
    assert!(state
        .store
        .lock()
        .unwrap()
        .encounters("es")
        .unwrap()
        .is_empty());
    handle.stop();
}
