use super::*;

#[test]
fn thinking_gaps_between_prompts_count_like_a_paused_flashcard() {
    let mut s = AmbientSessionizer::new(-180);
    // Two 20s prompts with 30s of thinking between them — Rosetta's shape.
    // The founder's rule: that thinking IS the engagement, same as the
    // flashcard clock counting a paused-but-active card.
    assert!(s.push("com.rosettastone", "es", 0, 20_000, 1).is_none());
    assert!(s
        .push("com.rosettastone", "es", 50_000, 70_000, 1)
        .is_none());
    let out = s.flush().expect("an open run flushes");

    assert_eq!(
        out.engaged_ms, 70_000,
        "prompts plus the thinking between them"
    );
    assert_eq!(out.started_at_ms, 0);
    assert_eq!(out.ended_at_ms, 70_000);
    assert_eq!(out.source.as_deref(), Some("ambient:com.rosettastone"));
    assert_eq!(out.kind, savi_core::engagement::ActivityKind::Ambient);
    assert_eq!(out.lang, "es");
    assert_eq!(out.tz_offset_min, -180);
}

#[test]
fn ambient_speech_stats_exclude_the_thinking_gaps() {
    // Measured WPM must divide by SPEECH time, not engaged time — the
    // whole point of tracking the two separately. Same Rosetta shape as
    // above: 20s prompt, 30s thinking, 20s prompt.
    let mut s = AmbientSessionizer::new(0);
    assert!(s.push("rosetta", "es", 0, 20_000, 50).is_none());
    assert!(s.push("rosetta", "es", 50_000, 70_000, 30).is_none());
    let out = s.flush().expect("an open run flushes");

    assert_eq!(out.engaged_ms, 70_000, "credit spans the gap");
    assert_eq!(out.speaking_ms, Some(40_000), "speech does not");
    assert_eq!(out.spoken_token_count, Some(80));
    assert_eq!(out.gloss_mode, None, "the gloss axis is meaningless here");
}

#[test]
fn a_long_silence_closes_the_run() {
    let mut s = AmbientSessionizer::new(0);
    assert!(s.push("app", "es", 0, 10_000, 1).is_none());
    // 61s past the last END → new run; the old one is emitted.
    let closed = s
        .push("app", "es", 10_000 + AMBIENT_RUN_GAP_MS + 1_000, 200_000, 1)
        .unwrap();
    assert_eq!(closed.engaged_ms, 10_000);
    let second = s.flush().unwrap();
    assert_eq!(second.started_at_ms, 10_000 + AMBIENT_RUN_GAP_MS + 1_000);
}

#[test]
fn an_app_or_language_change_closes_the_run() {
    let mut s = AmbientSessionizer::new(0);
    s.push("rosetta", "es", 0, 10_000, 1);
    let closed = s.push("spotify", "es", 11_000, 20_000, 1).unwrap();
    assert_eq!(closed.source.as_deref(), Some("ambient:rosetta"));

    let closed = s.push("spotify", "ja", 21_000, 30_000, 1).unwrap();
    assert_eq!(
        closed.lang, "es",
        "language flip is a different kind of listening"
    );
    assert_eq!(s.flush().unwrap().lang, "ja");
}

#[test]
fn blips_keep_a_run_alive_through_a_drill() {
    // The Rosetta shape: a transcribable lesson intro, then sub-2s prompts
    // with long thinks between — none transcribable, all engagement. The
    // blips extend the run (prompt + preceding think), so the drill phase
    // stops vanishing from learning time.
    let mut s = AmbientSessionizer::new(0);
    assert!(s.push("rosetta", "es", 0, 10_000, 20).is_none());
    let mut at = 10_000;
    for _ in 0..4 {
        at += 50_000; // a 50s think — well inside the run gap
        s.extend_if_open("rosetta", at, at + 1_000); // a one-second prompt
        at += 1_000;
    }
    let closed = s.flush().expect("the run is still open");
    assert_eq!(closed.engaged_ms, at, "thinks + prompts all credited");
    assert_eq!(closed.ended_at_ms, at);
    assert_eq!(
        closed.speaking_ms,
        Some(10_000),
        "blips add no speaking time (WPM stays honest)"
    );
}

#[test]
fn a_blip_alone_opens_no_run() {
    // No transcription → no language verdict → nothing to file it under.
    let mut s = AmbientSessionizer::new(0);
    s.extend_if_open("rosetta", 0, 1_000);
    assert!(s.flush().is_none());
}

#[test]
fn another_apps_blip_does_not_stretch_the_run() {
    let mut s = AmbientSessionizer::new(0);
    assert!(s.push("rosetta", "es", 0, 10_000, 1).is_none());
    s.extend_if_open("spotify", 15_000, 16_000);
    assert_eq!(s.flush().unwrap().engaged_ms, 10_000);
}

#[test]
fn a_blip_past_the_run_gap_does_not_resurrect_the_run() {
    let mut s = AmbientSessionizer::new(0);
    assert!(s.push("rosetta", "es", 0, 10_000, 1).is_none());
    let late = 10_000 + AMBIENT_RUN_GAP_MS + 1;
    s.extend_if_open("rosetta", late, late + 1_000);
    assert_eq!(s.flush().unwrap().engaged_ms, 10_000);
}

#[test]
fn runs_chunk_below_the_server_clamp() {
    use savi_core::engagement::MAX_SESSION_MS;
    // The server clamps engaged_ms at 5 minutes, so the sessionizer must
    // close BEFORE crossing it or the overshoot is silently lost on
    // ingest. 25s prompts + 1s pauses back-to-back, a Rosetta drill.
    let mut s = AmbientSessionizer::new(0);
    let mut emitted = Vec::new();
    for i in 0..30 {
        let start = i * 26_000;
        if let Some(done) = s.push("rosetta", "es", start, start + 25_000, 1) {
            emitted.push(done);
        }
    }
    emitted.extend(s.flush());

    assert!(emitted.len() >= 2, "a 13-minute drill cannot be one row");
    let total: i64 = emitted.iter().map(|e| e.engaged_ms).sum();
    // Every prompt is credited; the 1s pauses count except across a chunk
    // boundary, where the closed row can't absorb the next pause.
    assert!(
        total >= 30 * 25_000 && total <= 30 * 26_000,
        "chunking must not lose prompt time: {total}"
    );
    for e in &emitted {
        assert!(
            e.engaged_ms <= MAX_SESSION_MS,
            "a chunk above the clamp loses time"
        );
        assert!(e.engaged_ms <= e.ended_at_ms - e.started_at_ms);
    }
}

#[test]
fn idle_flush_lands_a_finished_run_without_waiting_for_shutdown() {
    let mut s = AmbientSessionizer::new(0);
    s.push("rosetta", "es", 0, 10_000, 1);
    assert!(
        s.flush_if_idle(10_000 + AMBIENT_RUN_GAP_MS).is_none(),
        "not idle yet"
    );
    let out = s.flush_if_idle(10_000 + AMBIENT_RUN_GAP_MS + 1).unwrap();
    assert_eq!(out.engaged_ms, 10_000);
    assert!(s.flush().is_none(), "nothing left open");
}

#[test]
fn empty_and_degenerate_runs_emit_nothing() {
    let mut s = AmbientSessionizer::new(0);
    assert!(s.flush().is_none());
    s.push("app", "es", 5_000, 5_000, 1); // zero-length window
    assert!(s.flush().is_none(), "zero engaged ms is not a session");
}

#[test]
fn host_tz_offset_is_a_real_utc_offset() {
    let off = host_tz_offset_min();
    assert!((-14 * 60..=14 * 60).contains(&off), "got {off}");
    assert_eq!(off % 15, 0, "every real zone is a quarter-hour multiple");
}
