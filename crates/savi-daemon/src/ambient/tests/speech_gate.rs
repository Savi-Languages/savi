use super::*;

#[test]
fn resample_halves_and_handles_441() {
    assert_eq!(resample_to_16k(&[0.5; 48_000], 48_000).len(), 16_000);
    let n = resample_to_16k(&[0.5; 44_100], 44_100).len();
    assert!((15_990..=16_010).contains(&n), "44.1k -> {n}");
    assert_eq!(resample_to_16k(&[0.5; 16_000], 16_000).len(), 16_000);
}

#[test]
fn gate_emits_a_window_after_a_silence_gap_and_reports_short_blips() {
    let mut gate = SpeechGate::new(16_000);
    // leading silence discarded
    assert!(gate.push(&silence(1.0, 16_000), 0).is_none());
    // speech accumulating
    assert!(gate.push(&tone(3.0, 16_000), 1_000).is_none());
    let w = window(gate.push(&silence(1.5, 16_000), 4_000));
    assert_eq!(w.started_at_ms, 1_000);
    assert!(
        w.samples.len() >= 3 * 16_000 - 1_600,
        "kept the speech: {}",
        w.samples.len()
    );

    // A short voiced blip (< MIN_SPEECH) is not transcribable, but it IS
    // engagement evidence — a Rosetta drill is made of little else.
    assert!(gate.push(&tone(0.5, 16_000), 10_000).is_none());
    match gate.push(&silence(1.5, 16_000), 10_500) {
        Some(GateOutput::Blip {
            started_at_ms,
            duration_ms,
        }) => {
            assert_eq!(started_at_ms, 10_000);
            assert!(
                (400..=600).contains(&duration_ms),
                "blip ms: {duration_ms}"
            );
        }
        other => panic!("expected a blip, got {:?}", other.is_some()),
    }
}

#[test]
fn gate_cuts_at_max_window() {
    let mut gate = SpeechGate::new(16_000);
    let mut cut = None;
    for i in 0..30 {
        if let Some(w) = gate.push(&tone(1.0, 16_000), i * 1_000) {
            cut = Some(w);
            break;
        }
    }
    let w = window(cut);
    assert!(
        (24 * 16_000..=26 * 16_000).contains(&w.samples.len()),
        "window len {}",
        w.samples.len()
    );
}

#[test]
fn gate_flush_and_reset() {
    let mut gate = SpeechGate::new(16_000);
    gate.push(&tone(3.0, 16_000), 0);
    assert!(gate.flush().is_some());
    gate.push(&tone(3.0, 16_000), 0);
    gate.reset();
    assert!(gate.flush().is_none());
}

// ── Engine tests (fake stream + fake transcriber, real store) ────────
