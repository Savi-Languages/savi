use super::*;

#[test]
fn sources_are_send() {
    fn assert_send<T: Send>() {}
    assert_send::<WasapiLoopbackSource>();
    assert_send::<SingleProcessLoopback>();
}

#[test]
fn lifecycle_without_start_yields_nothing() {
    let mut src = WasapiLoopbackSource::new();
    assert_eq!(src.name(), "wasapi-loopback");
    assert!(src.poll_chunk().is_none());
    assert_eq!(src.dropped_buffers(), 0);
    src.stop(); // idempotent, no-op when never started
    assert!(src.poll_chunk().is_none());
}

#[test]
fn single_process_lifecycle_without_start_yields_nothing() {
    let handle = ProcessHandle {
        id: 999_999,
        bundle_id: "chrome.exe".into(),
        owner: ProcessOwner::Other,
    };
    let mut src = spawn_single_process_tap(&handle).unwrap();
    assert_eq!(src.name(), "wasapi-process-loopback");
    assert!(src.poll_chunk().is_none());
    src.stop();
    assert!(src.poll_chunk().is_none());
}

/// `WAVEFORMATEX` is `repr(packed)`, so every field has to be copied to a
/// local before it can be compared — a reference into it is unaligned.
#[test]
fn wave_format_is_self_consistent() {
    let wf = wave_format(SampleFormat::F32, 2, 48_000);
    let (tag, bits, block, avg) = (
        wf.wFormatTag,
        wf.wBitsPerSample,
        wf.nBlockAlign,
        wf.nAvgBytesPerSec,
    );
    assert_eq!(tag, WAVE_FORMAT_IEEE_FLOAT);
    assert_eq!(bits, 32);
    assert_eq!(block, 8, "2 channels × 4 bytes");
    assert_eq!(avg, 48_000 * 8);

    let wf = wave_format(SampleFormat::I16, 1, 44_100);
    let (tag, block, avg) = (wf.wFormatTag, wf.nBlockAlign, wf.nAvgBytesPerSec);
    assert_eq!(tag, WAVE_FORMAT_PCM);
    assert_eq!(block, 2);
    assert_eq!(avg, 44_100 * 2);
}

#[test]
fn classify_reads_a_plain_float_format() {
    let wf = wave_format(SampleFormat::F32, 2, 48_000);
    let got = unsafe { classify_format(&wf) }.unwrap();
    assert_eq!(got.sample, SampleFormat::F32);
    assert_eq!(got.channels, 2);
    assert_eq!(got.sample_rate_hz, 48_000);
}

#[test]
fn classify_reads_an_extensible_float_format() {
    // What a real endpoint reports: EXTENSIBLE with a float subformat.
    let mut format = wave_format(SampleFormat::F32, 2, 48_000);
    format.wFormatTag = WAVE_FORMAT_EXTENSIBLE;
    format.cbSize = 22;
    let ext = WAVEFORMATEXTENSIBLE {
        Format: format,
        SubFormat: SUBTYPE_IEEE_FLOAT,
        ..Default::default()
    };
    let got =
        unsafe { classify_format(&ext as *const _ as *const WAVEFORMATEX) }
            .unwrap();
    assert_eq!(got.sample, SampleFormat::F32);
    assert_eq!(got.channels, 2);
}

#[test]
fn classify_rejects_what_it_cannot_decode() {
    let mut wf = wave_format(SampleFormat::I16, 2, 48_000);
    wf.wBitsPerSample = 24; // packed 24-bit: real, and not supported here
    assert!(unsafe { classify_format(&wf) }.is_err());

    let mut zero = wave_format(SampleFormat::F32, 2, 48_000);
    zero.nSamplesPerSec = 0;
    assert!(unsafe { classify_format(&zero) }.is_err());

    assert!(unsafe { classify_format(std::ptr::null()) }.is_err());
}

#[test]
fn every_offered_process_format_is_one_we_can_decode() {
    // The ladder and the decoder must agree, or a fallback that the
    // engine accepts would produce garbage samples.
    for (sample, channels, rate) in PROCESS_LOOPBACK_FORMATS {
        let wf = wave_format(sample, channels, rate);
        let got = unsafe { classify_format(&wf) }.expect("classifiable");
        assert_eq!(got.sample, sample);
        assert_eq!(got.channels, channels as usize);
        assert_eq!(got.sample_rate_hz, rate);
    }
}

#[test]
fn ownership_reads_the_parent_chain() {
    let table = ProcessTable {
        names: HashMap::from([
            (100, "savi.exe".to_string()),
            (200, "msedgewebview2.exe".to_string()),
            (300, "chrome.exe".to_string()),
        ]),
        parents: HashMap::from([(100, 1), (200, 100), (300, 1)]),
    };
    assert_eq!(
        table.owner(100, 100),
        ProcessOwner::SelfApp,
        "the app itself"
    );
    assert_eq!(
        table.owner(200, 100),
        ProcessOwner::SelfApp,
        "our WebView2 host — the reviewer's TTS comes out of here"
    );
    assert_eq!(
        table.owner(300, 100),
        ProcessOwner::Other,
        "someone's browser"
    );
    assert_eq!(
        table.owner(404, 100),
        ProcessOwner::Unknown,
        "a pid the snapshot never saw is not assumed to be a stranger"
    );
}

/// Live end-to-end check: needs an output device. Run manually:
/// `cargo test -p savi-daemon live_loopback -- --ignored --nocapture`
#[test]
#[ignore = "needs a live audio endpoint; run manually"]
fn live_loopback_captures_chunks() {
    let mut src = WasapiLoopbackSource::new();
    src.start().expect("start wasapi loopback");
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    let mut total_samples = 0usize;
    let mut rate = 0u32;
    while std::time::Instant::now() < deadline {
        if let Some(chunk) = src.poll_chunk() {
            total_samples += chunk.samples.len();
            rate = chunk.sample_rate_hz;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    src.stop();
    println!("captured {total_samples} samples at {rate} Hz");
    assert!(
        total_samples > 0,
        "no audio captured — WASAPI loopback delivers nothing while the \
         system is silent, so play something and re-run"
    );
}

/// The empty-enumeration line has to stay quiet about an idle machine
/// without going quiet about the failure it was written to catch.
#[test]
fn an_idle_endpoint_is_silent_but_an_impossible_one_is_not() {
    // Nothing playing: the endpoint still reports Windows' own
    // system-sounds session, every rescan, forever. Not news.
    assert!(
        is_ordinary_idle(1, 0),
        "one system-sounds session is the idle shape"
    );
    assert!(is_ordinary_idle(0, 0), "and so is none at all");

    // An endpoint has exactly ONE system-sounds session, so several means
    // whatever identifies it is over-matching — which is precisely what
    // `.is_ok()` on IsSystemSoundsSession did, reporting every session as
    // system sounds and leaving Windows capture recording nothing.
    assert!(
        !is_ordinary_idle(2, 0),
        "two is impossible and must be said out loud"
    );
    assert!(!is_ordinary_idle(9, 0), "as is nine");

    // A session the process table cannot name is a real gap, at any count.
    assert!(!is_ordinary_idle(1, 1));
    assert!(!is_ordinary_idle(0, 1));
}

/// The trap that made Windows capture record nothing at all.
///
/// `IsSystemSoundsSession` answers a QUESTION with an HRESULT — S_OK for
/// yes, S_FALSE for no — and both are success codes. So `.is_ok()`, which
/// is `self.0 >= 0`, is true for either answer, and a guard written that
/// way skips every session on the endpoint rather than just the OS's own.
/// Enumeration then returns empty forever: focus matches no process, the
/// capture reports itself recording, and every segment file stays at zero
/// bytes. Any windows-rs method whose docs say "returns S_FALSE" has to be
/// compared by VALUE; this pins the reason.
#[test]
fn s_false_is_a_success_code_so_is_ok_cannot_answer_a_question() {
    // Imported HERE, not at the top: the fix compares against S_OK, and a
    // module-level S_FALSE would be dead weight in every non-test build.
    use windows::Win32::Foundation::S_FALSE;
    assert!(S_OK.is_ok(), "yes");
    assert!(
        S_FALSE.is_ok(),
        "no — and STILL is_ok(), which is the whole trap"
    );
    assert_ne!(
        S_OK, S_FALSE,
        "so the two answers can only be told apart by value"
    );
}

/// Diagnostic, not an assertion: what the session enumerator sees and who
/// it thinks owns each process. The Windows twin of macOS's
/// `dump_audio_process_attribution`.
///
/// `cargo test -p savi-daemon dump_audio_process_attribution -- --ignored
/// --nocapture`
#[test]
#[ignore = "diagnostic: prints live audio processes"]
fn dump_audio_process_attribution() {
    println!("own pid: {}", unsafe { GetCurrentProcessId() });
    for h in enumerate_audio_processes() {
        println!("{:<30} pid={:<8} owner={:?}", h.bundle_id, h.id, h.owner);
    }
}

/// Live per-process check: needs a browser playing audio AND Windows 10
/// build 20348+.
/// `cargo test -p savi-daemon live_hub -- --ignored --nocapture`
#[test]
#[ignore = "needs a browser playing audio + Windows 10 20348+; \
            run manually"]
fn live_hub_focus_captures_browser_chunks() {
    let hub = super::super::hub::TapHub::system();
    let focus = hub
        .focus(crate::tap::browser_prefixes(None))
        .expect("focus");
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    let mut total_samples = 0usize;
    while std::time::Instant::now() < deadline {
        if let Some(chunk) = focus.try_chunk() {
            total_samples += chunk.samples.len();
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    drop(focus);
    hub.shutdown();
    println!("captured {total_samples} samples");
    assert!(
        total_samples > 0,
        "no browser audio captured — is a browser playing?"
    );
}

/// Live ambient check: ANY process playing audio, not just a browser.
///
/// This is the path that actually spawns a per-process loopback client, so
/// it is the one that exercises `activate_process_loopback_client` — the
/// function whose PROPVARIANT once handed a STACK pointer to
/// PropVariantClear and took the whole daemon down with
/// STATUS_STACK_BUFFER_OVERRUN. Browser-focused capture reaches it too, but
/// only when a browser happens to be playing; ambient reaches it with
/// anything at all, which is what makes it testable here.
///
/// `cargo test -p savi-daemon live_ambient -- --ignored --nocapture` with
/// any audio playing (`ffplay -f lavfi -i sine=frequency=440 -nodisp`).
#[test]
#[ignore = "needs any process playing audio + Windows 10 20348+; run \
     manually"]
fn live_ambient_taps_any_playing_process() {
    let hub = super::super::hub::TapHub::system();
    let rx = hub.start_ambient();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    let (mut samples, mut from) = (0usize, std::collections::BTreeSet::new());
    while std::time::Instant::now() < deadline {
        if let Ok(super::super::hub::AmbientEvent::Chunk(tagged)) =
            rx.recv_timeout(Duration::from_millis(200))
        {
            samples += tagged.chunk.samples.len();
            from.insert(tagged.bundle_id);
        }
    }
    hub.shutdown();
    println!("captured {samples} samples from {from:?}");
    assert!(
        samples > 0,
        "no audio captured at all — is anything playing?"
    );
}
