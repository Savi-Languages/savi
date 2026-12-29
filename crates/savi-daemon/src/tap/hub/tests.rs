use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

/// Endless per-process source; records whether stop() was called.
struct FakeTap {
    bundle: String,
    running: bool,
    stopped: Arc<AtomicBool>,
}

impl CaptureSource for FakeTap {
    fn name(&self) -> &'static str {
        "fake-tap"
    }
    fn start(&mut self) -> Result<(), CaptureError> {
        self.running = true;
        Ok(())
    }
    fn stop(&mut self) {
        self.running = false;
        self.stopped.store(true, Ordering::Relaxed);
    }
    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        if !self.running {
            return None;
        }
        Some(AudioChunk {
            samples: vec![0.25; 100],
            sample_rate_hz: 16_000,
            source_app: Some(self.bundle.clone()),
            captured_at_ms: 0,
        })
    }
}

struct Fixture {
    hub: Arc<TapHub>,
    spotify_stopped: Arc<AtomicBool>,
    #[allow(dead_code)]
    // symmetry with spotify_stopped; not asserted today
    chrome_stopped: Arc<AtomicBool>,
}

/// Two processes: Spotify always listed; Chrome listed from the
/// `chrome_from_call`-th enumeration onward (simulating the audio helper
/// appearing on first sound).
fn fixture(chrome_from_call: usize) -> Fixture {
    let spotify_stopped = Arc::new(AtomicBool::new(false));
    let chrome_stopped = Arc::new(AtomicBool::new(false));
    let calls = Arc::new(AtomicUsize::new(0));

    let s1 = spotify_stopped.clone();
    let s2 = chrome_stopped.clone();
    let spawner: TapSpawner = Box::new(move |handle| {
        let stopped = if handle.bundle_id.contains("spotify") {
            s1.clone()
        } else {
            s2.clone()
        };
        Ok(Box::new(FakeTap {
            bundle: handle.bundle_id.clone(),
            running: false,
            stopped,
        }))
    });
    let enumerator: ProcessEnumerator = Box::new(move || {
        let n = calls.fetch_add(1, Ordering::Relaxed);
        let mut procs = vec![ProcessHandle {
            id: 1,
            bundle_id: "com.spotify.client".into(),
            owner: ProcessOwner::Other,
        }];
        if n + 1 >= chrome_from_call {
            procs.push(ProcessHandle {
                id: 2,
                bundle_id: "com.google.Chrome.helper".into(),
                owner: ProcessOwner::Other,
            });
        }
        procs
    });
    let hub = TapHub::new_with_intervals(
        spawner,
        enumerator,
        Duration::from_millis(2),
        Duration::from_millis(25),
    );
    Fixture {
        hub,
        spotify_stopped,
        chrome_stopped,
    }
}

fn wait_for<F: FnMut() -> bool>(what: &str, mut cond: F) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !cond() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn background_switch_preserves_explicit_capture() {
    let f = fixture(1);
    f.hub.set_ambient_enabled(false);
    let rx = f.hub.start_ambient();
    let focus = f
        .hub
        .focus(crate::tap::browser_prefixes(Some("chrome")))
        .unwrap();
    assert!(f.hub.is_focused());
    drop(focus);
    assert!(f.hub.inner.lock().unwrap().taps.is_empty());
    f.hub.set_ambient_enabled(true);
    wait_for("resumed", || {
        matches!(rx.try_recv(), Ok(AmbientEvent::Chunk(_)))
    });
    f.hub.set_ambient_enabled(false);
    assert!(f.hub.inner.lock().unwrap().taps.is_empty());
    f.hub.shutdown();
}

#[test]
fn ambient_mode_streams_all_processes_tagged() {
    let f = fixture(1);
    let rx = f.hub.start_ambient();
    let mut seen = std::collections::HashSet::new();
    wait_for("both bundles to stream", || {
        while let Ok(event) = rx.try_recv() {
            if let AmbientEvent::Chunk(c) = event {
                seen.insert(c.bundle_id);
            }
        }
        seen.contains("com.spotify.client")
            && seen.contains("com.google.Chrome.helper")
    });
    f.hub.shutdown();
}

#[test]
fn recovery_replaces_same_process_taps_without_leaving_focus() {
    let f = fixture(1);
    let mut source = HubCaptureSource::new(
        f.hub.clone(),
        crate::tap::browser_prefixes(Some("chrome")),
    );
    source.start().unwrap();
    assert!(!f.chrome_stopped.load(Ordering::Relaxed));
    assert!(source.recover().unwrap());
    assert!(
        f.chrome_stopped.load(Ordering::Relaxed),
        "old tap must be torn down even with unchanged process id"
    );
    assert!(f.hub.is_focused());
    assert_eq!(f.hub.tapped_bundles(), vec!["com.google.Chrome.helper"]);
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut audible = false;
    while Instant::now() < deadline {
        if let Some(c) = source.poll_chunk() {
            audible = c.samples.iter().any(|x| *x > 0.1);
            if audible {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    source.stop();
    f.hub.shutdown();
    assert!(audible, "same receiver must receive rebuilt tap audio");
}

#[test]
fn focus_is_synchronous_and_exclusive() {
    let f = fixture(1);
    let ambient = f.hub.start_ambient();
    wait_for("ambient streaming", || {
        matches!(ambient.try_recv(), Ok(AmbientEvent::Chunk(_)))
    });

    let focus = f.hub.focus(crate::tap::browser_prefixes(None)).unwrap();
    assert!(f.hub.is_focused());
    // Synchronous attach: chunks flow without waiting for any rescan tick.
    wait_for("focused chrome chunks", || {
        focus
            .try_chunk()
            .map(|c| c.source_app == Some("com.google.Chrome.helper".into()))
            == Some(true)
    });
    assert!(
        f.spotify_stopped.load(Ordering::Relaxed),
        "spotify tap must stop on focus"
    );

    // Ambient sees the pause and then no more chunks.
    let mut paused = false;
    wait_for("pause event", || {
        while let Ok(event) = ambient.try_recv() {
            if matches!(event, AmbientEvent::Paused) {
                paused = true;
            }
        }
        paused
    });
    std::thread::sleep(Duration::from_millis(20));
    while let Ok(event) = ambient.try_recv() {
        assert!(
            !matches!(event, AmbientEvent::Chunk(_)),
            "no ambient chunks while focused"
        );
    }
    drop(focus);
    f.hub.shutdown();
}

#[test]
fn unfocus_resumes_ambient() {
    let f = fixture(1);
    let ambient = f.hub.start_ambient();
    let focus = f.hub.focus(crate::tap::browser_prefixes(None)).unwrap();
    drop(focus);
    assert!(!f.hub.is_focused());

    let mut resumed = false;
    let mut spotify_again = false;
    wait_for("resume + spotify chunks", || {
        while let Ok(event) = ambient.try_recv() {
            match event {
                AmbientEvent::Resumed => resumed = true,
                AmbientEvent::Chunk(c)
                    if resumed && c.bundle_id.contains("spotify") =>
                {
                    spotify_again = true;
                }
                _ => {}
            }
        }
        resumed && spotify_again
    });
    f.hub.shutdown();
}

#[test]
fn focus_with_no_match_is_ok_and_attaches_on_rescan() {
    // Chrome appears only from the 3rd enumeration.
    let f = fixture(3);
    let focus = f.hub.focus(crate::tap::browser_prefixes(None)).unwrap();
    assert!(f.hub.is_focused(), "empty match still focuses");
    wait_for("chrome to attach via rescan", || {
        focus.try_chunk().is_some()
    });
    drop(focus);
    f.hub.shutdown();
}

#[test]
fn a_focus_that_matches_nothing_is_not_silent_about_it() {
    // The quietest failure there is: focus finds no process, the capture
    // still reports itself recording, every announced segment file stays
    // zero bytes, and the first sign of trouble is ffmpeg calling those
    // files corrupt at finish. The hub is where the answer lives.
    let spawner: TapSpawner = Box::new(|_| {
        Ok(Box::new(ValueTap {
            value: 0.1,
            running: false,
        }))
    });
    // Audio processes exist, none of them a browser.
    let enumerator: ProcessEnumerator = Box::new(|| {
        vec![ProcessHandle {
            id: 9,
            bundle_id: "Discord.exe".into(),
            owner: ProcessOwner::Other,
        }]
    });
    let hub = TapHub::new_with_intervals(
        spawner,
        enumerator,
        Duration::from_millis(2),
        Duration::from_millis(5),
    );
    let focus = hub
        .focus(crate::tap::browser_prefixes(Some("chrome")))
        .unwrap();
    // No members, so no audio can ever arrive — which is exactly the
    // state that used to reach the user as an unreadable wav.
    std::thread::sleep(Duration::from_millis(60));
    assert!(
        focus.try_chunk().is_none(),
        "a hub with no matching tap must not invent audio"
    );
    drop(focus);
}

#[test]
fn focus_mixes_family_taps_instead_of_interleaving_their_streams() {
    // Two Chrome INSTANCES → two audio-service processes with the same
    // bundle family. One plays the movie; the other is a silent
    // registered audio client whose IOProc keeps delivering zero-buffers
    // (a Chrome that played anything earlier stays registered all day).
    // Concatenating both streams into the capture channel interleaves
    // ~100 ms of audio with ~100 ms of silence — the comb that shredded a
    // real movie capture. Focused capture must MIX the family instead:
    // sum(movie, zeros) = movie, contiguous.
    let spawner: TapSpawner = Box::new(move |handle| {
        let value = if handle.id == 2 { 0.25 } else { 0.0 };
        Ok(Box::new(ValueTap {
            value,
            running: false,
        }))
    });
    let enumerator: ProcessEnumerator = Box::new(|| {
        vec![
            ProcessHandle {
                id: 2,
                bundle_id: "com.google.Chrome.helper".into(),
                owner: ProcessOwner::Other,
            },
            ProcessHandle {
                id: 3,
                bundle_id: "com.google.Chrome.helper".into(),
                owner: ProcessOwner::Other,
            },
        ]
    });
    let hub = TapHub::new_with_intervals(
        spawner,
        enumerator,
        Duration::from_millis(2),
        Duration::from_millis(25),
    );

    let focus = hub.focus(crate::tap::browser_prefixes(None)).unwrap();
    let mut chunks = 0;
    let mut samples = 0usize;
    wait_for("mixed focused audio", || {
        while let Some(chunk) = focus.try_chunk() {
            assert!(
                chunk.samples.iter().all(|s| (s - 0.25).abs() < 1e-6),
                "a silent family tap leaked into the capture stream: {:?}",
                &chunk.samples[..4.min(chunk.samples.len())]
            );
            chunks += 1;
            samples += chunk.samples.len();
        }
        chunks >= 10
    });
    assert!(samples > 0);
    hub.shutdown();
}

/// Endless source emitting a constant sample value — a stand-in for "the
/// movie" (non-zero) vs "a silent registered audio client" (zero).
struct ValueTap {
    value: f32,
    running: bool,
}

impl CaptureSource for ValueTap {
    fn name(&self) -> &'static str {
        "value-tap"
    }
    fn start(&mut self) -> Result<(), CaptureError> {
        self.running = true;
        Ok(())
    }
    fn stop(&mut self) {
        self.running = false;
    }
    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        if !self.running {
            return None;
        }
        Some(AudioChunk {
            samples: vec![self.value; 100],
            sample_rate_hz: 16_000,
            source_app: Some("com.google.Chrome.helper".into()),
            captured_at_ms: 0,
        })
    }
}

#[test]
fn hub_capture_source_adapts_the_trait() {
    let f = fixture(1);
    let ambient = f.hub.start_ambient();
    let mut source = HubCaptureSource::new(
        f.hub.clone(),
        crate::tap::browser_prefixes(None),
    );

    source.start().unwrap();
    assert!(f.hub.is_focused());
    wait_for("chunks through the CaptureSource seam", || {
        source.poll_chunk().is_some()
    });

    source.stop();
    assert!(!f.hub.is_focused());
    let mut resumed = false;
    wait_for("ambient resumed after source stop", || {
        while let Ok(event) = ambient.try_recv() {
            if matches!(event, AmbientEvent::Resumed) {
                resumed = true;
            }
        }
        resumed
    });
    f.hub.shutdown();
}
