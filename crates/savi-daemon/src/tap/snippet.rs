use super::*;

/// A short audio snippet held in memory for immediate local use (e.g. the
/// desktop capture-test panel). Raw audio is never persisted or synced —
/// hard product constraint — so there is deliberately no save/serialize
/// support here.
pub struct Snippet {
    pub samples: Vec<f32>,
    pub sample_rate_hz: u32,
}

/// Drive `source` until ~`duration` of audio is collected, then stop it.
/// Deadline defaults to `2 × duration + 2 s` to absorb startup latency.
pub fn record_snippet(
    source: &mut dyn CaptureSource,
    duration: std::time::Duration,
) -> Result<Snippet, CaptureError> {
    record_snippet_with_deadline(
        source,
        duration,
        duration * 2 + std::time::Duration::from_secs(2),
    )
}

/// As [`record_snippet`], with an explicit wall-clock deadline. Returns
/// whatever was captured when the deadline hits (possibly shorter than
/// `duration`), or `Unavailable` if no audio arrived at all.
pub fn record_snippet_with_deadline(
    source: &mut dyn CaptureSource,
    duration: std::time::Duration,
    deadline: std::time::Duration,
) -> Result<Snippet, CaptureError> {
    source.start()?;
    let deadline = std::time::Instant::now() + deadline;
    let mut samples: Vec<f32> = Vec::new();
    let mut sample_rate_hz = 0u32;
    loop {
        match source.poll_chunk() {
            Some(chunk) => {
                sample_rate_hz = chunk.sample_rate_hz;
                samples.extend_from_slice(&chunk.samples);
                let target =
                    (duration.as_secs_f64() * sample_rate_hz as f64) as usize;
                if target > 0 && samples.len() >= target {
                    samples.truncate(target);
                    break;
                }
            }
            None => std::thread::sleep(std::time::Duration::from_millis(20)),
        }
        if std::time::Instant::now() >= deadline {
            break;
        }
    }
    source.stop();
    if samples.is_empty() || sample_rate_hz == 0 {
        return Err(CaptureError::Unavailable(
            "no audio arrived before the recording deadline".into(),
        ));
    }
    Ok(Snippet {
        samples,
        sample_rate_hz,
    })
}
