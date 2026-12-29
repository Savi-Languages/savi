use super::*;

#[test]
fn source_is_send() {
    fn assert_send<T: Send>() {}
    assert_send::<CoreAudioTapSource>();
    assert_send::<SingleProcessTap>();
}

#[test]
fn single_process_tap_lifecycle_without_start_yields_nothing() {
    let handle = super::super::hub::ProcessHandle {
        id: 999_999,
        bundle_id: "com.example.app".into(),
        owner: ProcessOwner::Other,
    };
    let mut src = spawn_single_process_tap(&handle).unwrap();
    assert_eq!(src.name(), "coreaudio-single-process-tap");
    assert!(src.poll_chunk().is_none());
    src.stop(); // idempotent before start
    assert!(src.poll_chunk().is_none());
}

/// Live end-to-end check: needs the system-audio permission AND a browser
/// (e.g. Chrome) playing audio. Run manually:
/// `cargo test -p savi-daemon live_hub -- --ignored --nocapture`
#[test]
#[ignore = "needs system-audio permission + a browser playing audio; run \
     manually"]
fn live_hub_focus_captures_browser_chunks() {
    let hub = super::super::hub::TapHub::system();
    let focus = hub
        .focus(crate::tap::browser_prefixes(None))
        .expect("focus");
    let deadline =
        std::time::Instant::now() + std::time::Duration::from_secs(10);
    let mut total_samples = 0usize;
    while std::time::Instant::now() < deadline {
        if let Some(chunk) = focus.try_chunk() {
            total_samples += chunk.samples.len();
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    drop(focus);
    hub.shutdown();
    println!("captured {total_samples} samples");
    assert!(
        total_samples > 0,
        "no browser audio captured — is a browser playing?"
    );
}

/// Diagnostic, not an assertion: what the tap currently sees and who it
/// thinks owns it. Run when ambient records something it shouldn't (or
/// misses something it should) — several apps share one WebKit helper
/// bundle id, so the owner column is the only way to tell them apart.
///
/// `cargo test -p savi-daemon dump_audio_process_attribution -- --ignored
/// --nocapture`
#[test]
#[ignore = "diagnostic: prints live audio processes"]
fn dump_audio_process_attribution() {
    println!("own responsible pid: {:?}", own_responsible_pid());
    for h in enumerate_audio_processes() {
        println!("{:<40} obj={:<6} owner={:?}", h.bundle_id, h.id, h.owner);
    }
}

#[test]
fn this_mac_can_attribute_a_process_to_its_owning_app() {
    // The ambient exclusion narrows from "skip all WebKit audio" to "skip
    // OUR webview" only while macOS will name a responsible process. If
    // this ever fails, attribution is gone and every WKWebView host —
    // Safari included — falls back to being skipped wholesale.
    assert!(
        own_responsible_pid().is_some(),
        "responsibility_get_pid_responsible_for_pid unavailable: ambient \
         has fallen back to skipping all webview audio"
    );
    // An ordinary app is responsible for itself, which is what makes the
    // comparison in `process_owner` hold for the app the daemon lives in.
    assert_eq!(
        own_responsible_pid(),
        responsible_pid(unsafe { libc::getpid() })
    );
}

#[test]
fn status_desc_renders_fourcc_when_printable() {
    let nope = ffi::fourcc(b"nope") as i32;
    assert_eq!(status_desc(nope), format!("{nope} ('nope')"));
    assert_eq!(status_desc(-50), "-50");
    assert_eq!(status_desc(0), "0");
}

#[test]
fn lifecycle_without_start_yields_nothing() {
    let mut src = CoreAudioTapSource::new();
    assert_eq!(src.name(), "coreaudio-tap");
    assert!(src.poll_chunk().is_none());
    assert_eq!(src.dropped_buffers(), 0);
    src.stop(); // idempotent, no-op when never started
    assert!(src.poll_chunk().is_none());
}

/// Live end-to-end check. Needs the system-audio recording permission
/// and an output device; run manually:
/// `cargo test -p savi-core live_tap -- --ignored --nocapture`
#[test]
#[ignore = "needs system-audio recording permission; run manually"]
fn live_tap_captures_chunks() {
    let mut src = CoreAudioTapSource::new();
    src.start().expect("start core audio tap");
    let deadline =
        std::time::Instant::now() + std::time::Duration::from_secs(3);
    let mut total_samples = 0usize;
    let mut rate = 0u32;
    while std::time::Instant::now() < deadline {
        if let Some(chunk) = src.poll_chunk() {
            total_samples += chunk.samples.len();
            rate = chunk.sample_rate_hz;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    src.stop();
    // The tap delivers buffers (zeros when silent) whenever IO runs, so
    // this passes without audio playing — it verifies the full plumbing.
    assert!(rate > 0, "no chunks were delivered");
    assert!(
        total_samples > rate as usize,
        "expected >1s of samples, got {total_samples} at {rate} Hz"
    );
}
