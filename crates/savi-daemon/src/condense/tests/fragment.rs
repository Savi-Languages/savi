use super::*;

/// The deliverable must be FRAGMENTED, or a client wanting three seconds
/// of it has to take the whole file — the cost this format change exists
/// to remove. Asserted structurally rather than by trusting the flags,
/// since an ffmpeg that silently ignored them would leave no other trace.
#[test]
fn the_condensed_deliverable_is_a_fragmented_mp4() {
    if !tool_on_path("ffmpeg") {
        eprintln!(
            "skipping the_condensed_deliverable_is_a_fragmented_mp4: \
             no ffmpeg"
        );
        return;
    }
    let dir = test_scratch_dir("frag");
    let tone = gen_tone(&dir, 10);
    let out = dir.join("out.m4a");
    condense_audio(
        &tone,
        &[Span {
            start_ms: 0,
            end_ms: 8000,
        }],
        &out,
    )
    .unwrap();

    let boxes = box_types(&out);
    assert!(
        boxes.iter().any(|b| b == "moof"),
        "no moof — not fragmented: {boxes:?}"
    );
    // The init segment must come FIRST: a client fetches it before it can
    // decode any fragment, and a trailing index would cost an extra
    // round trip to the end of the file every single time.
    let moov = boxes.iter().position(|b| b == "moov").expect("moov");
    let moof = boxes.iter().position(|b| b == "moof").expect("moof");
    assert!(moov < moof, "moov must precede the fragments: {boxes:?}");
    // Several fragments, i.e. the duration actually took effect — one
    // giant fragment would be a plain file wearing a moof.
    let n = boxes.iter().filter(|b| *b == "moof").count();
    assert!(
        n >= 2,
        "expected multiple ~2s fragments, got {n}: {boxes:?}"
    );
    // And INDEXED up front: without a `sidx` between the init and the
    // first fragment, Chrome cannot learn the duration (the empty CMAF
    // moov says 0) or seek ahead without reading every fragment first.
    let sidx = boxes
        .iter()
        .position(|b| b == "sidx")
        .expect("no sidx — duration unknowable up front");
    assert!(
        moov < sidx && sidx < moof,
        "sidx must sit between moov and the first moof: {boxes:?}"
    );
    assert!(is_indexed_fragmented_mp4(&fs::read(&out).unwrap()));
}

#[test]
fn is_fragmented_mp4_reads_structure_not_guesses() {
    // Real layouts, shortened: a plain file (index last) and a fragmented
    // one. Garbage and truncation must answer "no" rather than loop or
    // panic — this runs on bytes fetched from Drive.
    // Sizes must match the bytes present: 0x0c = the 12-byte ftyp below.
    let plain =
        b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08free\x00\x00\x00\x08mdat";
    assert!(!is_fragmented_mp4(plain));
    let frag =
        b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\x00\x00\x00\x08moof";
    assert!(is_fragmented_mp4(frag));
    assert!(!is_fragmented_mp4(b""));
    assert!(!is_fragmented_mp4(b"not an mp4 at all"));
    // A zero-length box would otherwise spin forever.
    assert!(!is_fragmented_mp4(
        b"\x00\x00\x00\x00abcd\x00\x00\x00\x08moof"
    ));
}

#[test]
fn is_indexed_fragmented_mp4_wants_a_sidx_before_the_first_fragment() {
    let indexed = b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\
        \x00\x00\x00\x08sidx\x00\x00\x00\x08moof";
    assert!(is_indexed_fragmented_mp4(indexed));
    // Fragmented but unindexed — the 0.29.0 format every old episode has.
    let unindexed =
        b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\x00\x00\x00\x08moof";
    assert!(!is_indexed_fragmented_mp4(unindexed));
    // A sidx AFTER the fragments indexes nothing a streaming reader sees.
    let late = b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\
        \x00\x00\x00\x08moof\x00\x00\x00\x08sidx";
    assert!(!is_indexed_fragmented_mp4(late));
    // A plain file with a sidx is not fragmented.
    let plain =
        b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08sidx\x00\x00\x00\x08mdat";
    assert!(!is_indexed_fragmented_mp4(plain));
    assert!(!is_indexed_fragmented_mp4(b""));
    assert!(!is_indexed_fragmented_mp4(
        b"\x00\x00\x00\x00sidx\x00\x00\x00\x08moof"
    ));
}

#[test]
fn fragment_audio_bytes_indexes_an_unindexed_fragmented_file_losslessly() {
    if !tool_on_path("ffmpeg") {
        eprintln!(
            "skipping fragment_audio_bytes_indexes_an_unindexed_\
             fragmented_file_losslessly: no ffmpeg"
        );
        return;
    }
    let dir = test_scratch_dir("fragindex");
    let tone = gen_tone(&dir, 8);
    // The pre-index format: what every already-migrated episode is.
    let old = dir.join("old.m4a");
    let status = crate::proc::tool("ffmpeg")
        .args(["-hide_banner", "-nostdin", "-y", "-i"])
        .arg(&tone)
        .args([
            "-c",
            "copy",
            "-movflags",
            "+cmaf",
            "-frag_duration",
            "2000000",
        ])
        .arg(&old)
        .status()
        .unwrap();
    assert!(status.success());
    let old_bytes = fs::read(&old).unwrap();
    assert!(
        is_fragmented_mp4(&old_bytes) && !is_indexed_fragmented_mp4(&old_bytes)
    );

    let out = fragment_audio_bytes(&old_bytes).expect("index");
    assert!(
        is_indexed_fragmented_mp4(&out),
        "output must carry a sidx up front"
    );
    // Same audio: a stream copy decodes to identical PCM.
    let pcm = |bytes: &[u8], name: &str| {
        let p = dir.join(name);
        fs::write(&p, bytes).unwrap();
        crate::proc::tool("ffmpeg")
            .args(["-v", "error", "-i"])
            .arg(&p)
            .args(["-f", "s16le", "-ac", "1", "-"])
            .output()
            .unwrap()
            .stdout
    };
    assert_eq!(
        pcm(&old_bytes, "a.m4a"),
        pcm(&out, "b.m4a"),
        "the remux changed the audio"
    );
}

#[test]
fn fragment_audio_bytes_converts_and_is_idempotent() {
    if !tool_on_path("ffmpeg") {
        eprintln!(
            "skipping \
             fragment_audio_bytes_converts_and_is_idempotent: no ffmpeg"
        );
        return;
    }
    let dir = test_scratch_dir("fragbytes");
    let tone = gen_tone(&dir, 6);
    let plain = fs::read(&tone).unwrap();
    assert!(
        !is_fragmented_mp4(&plain),
        "fixture should start unfragmented"
    );

    let out = fragment_audio_bytes(&plain).expect("fragment");
    assert!(is_fragmented_mp4(&out), "output must carry fragments");
    assert!(is_indexed_fragmented_mp4(&out), "and an up-front index");
    // A stream copy, so it stays about the same size — a re-encode or a
    // truncation would show up here as a large swing.
    let ratio = out.len() as f64 / plain.len() as f64;
    assert!(
        (0.9..1.2).contains(&ratio),
        "size ratio {ratio} suggests a re-encode"
    );

    // Re-running is a no-op the caller can rely on: the migration retries
    // per episode and must not re-pay ffmpeg or stack fragments.
    let again = fragment_audio_bytes(&out).expect("re-fragment");
    assert!(is_fragmented_mp4(&again));
}
