use super::*;

#[test]
fn wav_writer_keeps_existing_samples_and_initializes_empty_placeholders() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s0.wav");
    std::fs::File::create(&path).unwrap();
    let mut writer = WavWriter::create(&path, 16_000).unwrap();
    writer.append(&[0.25, 0.5]).unwrap();
    writer.finalize().unwrap();
    let banked = std::fs::read(&path).unwrap();

    assert_eq!(
        WavWriter::create(&path, 16_000).err().unwrap().kind(),
        std::io::ErrorKind::AlreadyExists
    );
    assert_eq!(std::fs::read(path).unwrap(), banked);
}

#[test]
fn wav_writer_produces_a_valid_header_and_sizes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("seg.wav");
    let mut writer = WavWriter::create(&path, 16_000).unwrap();
    // clamps the last two
    writer.append(&[0.0, 0.5, -0.5, 1.5, -1.5]).unwrap();
    let total = writer.finalize().unwrap();
    assert_eq!(total, 44 + 10);

    let bytes = std::fs::read(&path).unwrap();
    assert_eq!(bytes.len() as u64, total);
    assert_eq!(&bytes[0..4], b"RIFF");
    assert_eq!(u32::from_le_bytes(bytes[4..8].try_into().unwrap()), 36 + 10);
    assert_eq!(&bytes[8..12], b"WAVE");
    assert_eq!(
        u32::from_le_bytes(bytes[24..28].try_into().unwrap()),
        16_000
    );
    assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()), 10);
    // Samples: 0, half, -half, clamped max, clamped min.
    let s = |i: usize| {
        i16::from_le_bytes(bytes[44 + i * 2..46 + i * 2].try_into().unwrap())
    };
    assert_eq!(s(0), 0);
    assert_eq!(s(1), (0.5f32 * i16::MAX as f32).round() as i16);
    assert_eq!(s(3), i16::MAX);
    assert_eq!(s(4), -i16::MAX);
}

/// The compatibility contract with the stitcher: a WavWriter file must be
/// measurable by the exact ffmpeg decode `finish_session` uses.
#[test]
fn wav_writer_output_is_measurable_by_the_stitch_pipeline() {
    let available = crate::proc::tool("ffmpeg")
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !available {
        eprintln!("skipping: ffmpeg not on PATH");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("seg.wav");
    let mut writer = WavWriter::create(&path, 16_000).unwrap();
    // 2 s of a quiet ramp.
    let samples: Vec<f32> =
        (0..32_000).map(|i| (i % 100) as f32 / 1000.0).collect();
    writer.append(&samples).unwrap();
    writer.finalize().unwrap();

    let ms = crate::capture::measure_audio_ms(&path)
        .expect("ffmpeg must decode our wav");
    assert!((1900..=2100).contains(&ms), "expected ~2000ms, got {ms}");
}
