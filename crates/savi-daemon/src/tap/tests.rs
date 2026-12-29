use super::*;
use std::time::Duration;

#[test]
fn fake_capture_lifecycle() {
    let mut src = FakeCaptureSource::new(2);
    assert!(src.poll_chunk().is_none(), "no chunks before start");

    src.start().unwrap();
    let first = src.poll_chunk().expect("first chunk");
    assert_eq!(first.sample_rate_hz, 16_000);
    assert!(src.poll_chunk().is_some(), "second chunk");
    assert!(src.poll_chunk().is_none(), "exhausted after two chunks");

    let mut src = FakeCaptureSource::new(1);
    src.start().unwrap();
    src.stop();
    assert!(src.poll_chunk().is_none(), "no chunks after stop");
}

#[test]
fn record_snippet_collects_exactly_the_target_duration() {
    // Fake source offers 3 × 1600 samples @ 16 kHz = 0.3 s; ask for 0.2 s.
    let mut src = FakeCaptureSource::new(3);
    let snippet = record_snippet(&mut src, Duration::from_millis(200)).unwrap();
    assert_eq!(snippet.sample_rate_hz, 16_000);
    assert_eq!(
        snippet.samples.len(),
        3200,
        "truncated to the requested duration"
    );
}

#[test]
fn record_snippet_returns_partial_capture_at_deadline() {
    // Only 0.1 s is available but 1 s is requested: deadline wins.
    let mut src = FakeCaptureSource::new(1);
    let snippet = record_snippet_with_deadline(
        &mut src,
        Duration::from_secs(1),
        Duration::from_millis(50),
    )
    .unwrap();
    assert_eq!(snippet.samples.len(), 1600);
}

#[test]
fn record_snippet_errors_when_no_audio_arrives() {
    let mut src = FakeCaptureSource::new(0);
    let err = record_snippet_with_deadline(
        &mut src,
        Duration::from_secs(1),
        Duration::from_millis(50),
    );
    assert!(err.is_err(), "empty capture should be an error");
}

#[test]
fn browser_bundle_matching_covers_helper_subprocesses() {
    let all = BROWSER_BUNDLE_PREFIXES;
    assert!(matches_browser_bundle("com.google.Chrome", all));
    assert!(matches_browser_bundle("com.google.Chrome.helper", all));
    assert!(matches_browser_bundle("com.apple.WebKit.GPU", all));
    assert!(matches_browser_bundle("ORG.MOZILLA.FIREFOX", all));
    assert!(!matches_browser_bundle("com.spotify.client", all));
    assert!(!matches_browser_bundle("", all));
}

#[test]
fn browser_hint_narrows_the_family_and_unknown_hints_keep_everything() {
    assert_eq!(
        browser_prefixes(Some("chrome")),
        &["com.google.chrome", "chrome.exe"]
    );
    assert_eq!(
        browser_prefixes(Some("Chrome")),
        &["com.google.chrome", "chrome.exe"]
    );
    assert_eq!(
        browser_prefixes(Some("safari")),
        &["com.apple.safari", "com.apple.webkit"]
    );
    assert_eq!(browser_prefixes(Some("netscape")), BROWSER_BUNDLE_PREFIXES);
    assert_eq!(browser_prefixes(None), BROWSER_BUNDLE_PREFIXES);

    // A Chrome hint must not match Spotify but must match the helper.
    let chrome = browser_prefixes(Some("chrome"));
    assert!(matches_browser_bundle("com.google.Chrome.helper", chrome));
    assert!(!matches_browser_bundle("com.brave.Browser", chrome));
}

#[test]
fn windows_executables_match_the_same_way_bundle_ids_do() {
    let all = BROWSER_BUNDLE_PREFIXES;
    assert!(matches_browser_bundle("chrome.exe", all));
    assert!(
        matches_browser_bundle("Chrome.exe", all),
        "case-insensitive"
    );
    assert!(matches_browser_bundle("msedge.exe", all));
    assert!(matches_browser_bundle("firefox.exe", all));
    assert!(!matches_browser_bundle("spotify.exe", all));
    assert!(!matches_browser_bundle("savi.exe", all));

    // THE reason every Windows entry spells out `.exe`: WebView2 is not a
    // browser, and on a Savi machine one of these is our own webview.
    // `msedge` as a prefix would have swallowed it.
    assert!(
        !matches_browser_bundle("msedgewebview2.exe", all),
        "WebView2 hosts must not be treated as browsers"
    );

    // Hints stay per-family across platforms.
    let edge = browser_prefixes(Some("edge"));
    assert!(matches_browser_bundle("msedge.exe", edge));
    assert!(!matches_browser_bundle("chrome.exe", edge));
    assert!(!matches_browser_bundle("msedgewebview2.exe", edge));
}

/// The two identity namespaces share one list, which is only safe while
/// they cannot collide.
#[test]
fn the_two_identity_namespaces_do_not_overlap() {
    for prefix in BROWSER_BUNDLE_PREFIXES {
        let is_executable = prefix.ends_with(".exe");
        // Reverse-DNS: at least two dots (`com.google.chrome`).
        let is_bundle_id = !is_executable && prefix.matches('.').count() >= 2;
        assert!(
            is_executable ^ is_bundle_id,
            "{prefix} is neither clearly an executable name nor a bundle id"
        );
        assert_eq!(
            *prefix,
            prefix.to_ascii_lowercase(),
            "{prefix} must be lowercase — the matcher lowercases only its \
                 input"
        );
    }
}

#[test]
fn chunk_assembler_emits_only_once_it_holds_a_full_chunk() {
    let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<f32>>(8);
    let mut asm = ChunkAssembler::new();
    assert!(asm.poll(&rx, 16_000, None).is_none(), "nothing queued yet");

    // 16 kHz → a chunk is 1600 samples. Deliver it in awkward pieces.
    tx.send(vec![0.5; 1000]).unwrap();
    assert!(asm.poll(&rx, 16_000, None).is_none(), "still short");
    tx.send(vec![0.5; 700]).unwrap();
    let chunk = asm.poll(&rx, 16_000, Some("chrome.exe")).expect("a chunk");
    assert_eq!(chunk.samples.len(), 1700, "carries everything buffered");
    assert_eq!(chunk.sample_rate_hz, 16_000);
    assert_eq!(chunk.source_app.as_deref(), Some("chrome.exe"));
    assert!(chunk.captured_at_ms > 0);

    assert!(asm.poll(&rx, 16_000, None).is_none(), "buffer was taken");
}

#[test]
fn chunk_assembler_clear_drops_a_part_built_chunk() {
    let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<f32>>(8);
    let mut asm = ChunkAssembler::new();
    tx.send(vec![1.0; 1000]).unwrap();
    assert!(asm.poll(&rx, 16_000, None).is_none());
    asm.clear();
    tx.send(vec![1.0; 1000]).unwrap();
    // Without the clear this would be 2000 samples spanning a stop/start.
    assert!(
        asm.poll(&rx, 16_000, None).is_none(),
        "the first 1000 are gone"
    );
}

#[test]
fn downmix_interleaved_stereo_averages_frames() {
    let mut out = Vec::new();
    downmix_interleaved(&[1.0, 0.0, 0.5, 0.5, -1.0, 1.0], 2, &mut out);
    assert_eq!(out, vec![0.5, 0.5, 0.0]);
}

#[test]
fn downmix_interleaved_mono_passes_through() {
    let mut out = Vec::new();
    downmix_interleaved(&[0.1, 0.2, 0.3], 1, &mut out);
    assert_eq!(out, vec![0.1, 0.2, 0.3]);
}

#[test]
fn downmix_interleaved_zero_channels_treated_as_mono() {
    let mut out = Vec::new();
    downmix_interleaved(&[0.25, 0.75], 0, &mut out);
    assert_eq!(out, vec![0.25, 0.75]);
}

#[test]
fn downmix_interleaved_drops_a_partial_trailing_frame() {
    // `chunks_exact` is deliberate: half a frame is not a sample.
    let mut out = Vec::new();
    downmix_interleaved(&[1.0, 1.0, 1.0], 2, &mut out);
    assert_eq!(out, vec![1.0]);
}

#[test]
fn downmix_planar_averages_and_truncates_to_shortest() {
    let mut out = Vec::new();
    downmix_planar(&[vec![1.0, 1.0, 1.0], vec![0.0, 0.5]], &mut out);
    assert_eq!(out, vec![0.5, 0.75]);
}

#[test]
fn downmix_planar_empty_input_is_empty() {
    let mut out = Vec::new();
    downmix_planar(&[], &mut out);
    assert!(out.is_empty());
}

#[test]
fn decode_f32_stereo_averages_to_mono() {
    let mut bytes = Vec::new();
    for s in [1.0f32, 0.0, 0.5, 0.5] {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    let mut out = Vec::new();
    decode_to_mono(&bytes, SampleFormat::F32, 2, &mut out);
    assert_eq!(out, vec![0.5, 0.5]);
}

#[test]
fn decode_i16_scales_by_the_full_range_so_nothing_clips_past_minus_one() {
    let mut bytes = Vec::new();
    for s in [i16::MAX, i16::MIN, 0] {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    let mut out = Vec::new();
    decode_to_mono(&bytes, SampleFormat::I16, 1, &mut out);
    assert!((out[0] - 0.999_969_5).abs() < 1e-6, "got {}", out[0]);
    assert_eq!(out[1], -1.0, "the negative rail is exactly -1.0");
    assert_eq!(out[2], 0.0);
}

#[test]
fn decode_i32_scales_to_the_same_range() {
    let mut bytes = Vec::new();
    for s in [i32::MIN, 0i32] {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    let mut out = Vec::new();
    decode_to_mono(&bytes, SampleFormat::I32, 1, &mut out);
    assert_eq!(out, vec![-1.0, 0.0]);
}

#[test]
fn decode_drops_a_partial_trailing_frame_and_survives_junk_sizes() {
    // 3 floats of a stereo stream: one whole frame plus half of another.
    let mut bytes = Vec::new();
    for s in [1.0f32, 1.0, 1.0] {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    let mut out = Vec::new();
    decode_to_mono(&bytes, SampleFormat::F32, 2, &mut out);
    assert_eq!(out, vec![1.0]);

    out.clear();
    decode_to_mono(&[], SampleFormat::F32, 2, &mut out);
    assert!(out.is_empty());

    // Zero channels is nonsense the driver should never report; treat it
    // as mono rather than dividing by zero.
    out.clear();
    decode_to_mono(&1.0f32.to_le_bytes(), SampleFormat::F32, 0, &mut out);
    assert_eq!(out, vec![1.0]);
}

#[test]
fn descendant_walk_finds_a_webview_child_and_stops_at_a_stranger() {
    let parents: std::collections::HashMap<u32, u32> =
        [(100, 1), (200, 100), (300, 200), (400, 1)]
            .into_iter()
            .collect();

    assert!(
        is_self_or_descendant(&parents, 100, 100),
        "a process is its own"
    );
    assert!(is_self_or_descendant(&parents, 200, 100), "direct child");
    assert!(is_self_or_descendant(&parents, 300, 100), "grandchild");
    assert!(
        !is_self_or_descendant(&parents, 400, 100),
        "sibling subtree"
    );
    assert!(
        !is_self_or_descendant(&parents, 100, 200),
        "child is not the parent"
    );
    assert!(!is_self_or_descendant(&parents, 999, 100), "unknown pid");
}

#[test]
fn descendant_walk_terminates_on_a_recycled_pid_loop() {
    // A pid-reuse artefact: two processes each recorded as the other's
    // parent. Without the depth bound this walk never returns.
    let parents: std::collections::HashMap<u32, u32> =
        [(10, 20), (20, 10), (30, 30)].into_iter().collect();
    assert!(!is_self_or_descendant(&parents, 10, 999));
    assert!(!is_self_or_descendant(&parents, 30, 999), "self-parent");
    assert!(
        is_self_or_descendant(&parents, 20, 10),
        "a real link still resolves"
    );
}
