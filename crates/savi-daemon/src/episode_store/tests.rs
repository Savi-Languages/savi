use super::*;

// ── plan_take_stitch (pure) ──────────────────────────────────────────

fn layer(audio: &str, covered: &[(i64, i64)]) -> TakeLayer {
    TakeLayer {
        audio: PathBuf::from(format!("/tmp/{audio}.m4a")),
        covered: covered.to_vec(),
    }
}

/// (media start, media end, source file stem) per clip.
fn clips(steps: &[StitchStep]) -> Vec<(i64, i64, String)> {
    steps
        .iter()
        .map(|s| {
            let name =
                s.input.file_stem().unwrap().to_string_lossy().into_owned();
            (
                s.delay_ms,
                s.delay_ms + (s.trim_end_ms - s.trim_start_ms),
                name,
            )
        })
        .collect()
}

fn dummy_audio(dir: &Path, name: &str) -> PathBuf {
    let p = dir.join(name);
    std::fs::write(&p, b"fake-aac-bytes").unwrap();
    p
}

fn ffmpeg_available() -> bool {
    crate::proc::tool("ffmpeg")
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn tone(dir: &Path, name: &str, freq: u32, secs: u32) -> PathBuf {
    let p = dir.join(name);
    let ok = crate::proc::tool("ffmpeg")
        .args(["-hide_banner", "-nostdin", "-y", "-f", "lavfi", "-i"])
        .arg(format!("sine=frequency={freq}:duration={secs}"))
        .args(["-c:a", "aac"])
        .arg(&p)
        .output()
        .unwrap();
    assert!(
        ok.status.success(),
        "tone gen: {}",
        String::from_utf8_lossy(&ok.stderr)
    );
    p
}

fn line(idx: u32, start_s: &str, end_s: &str, text: &str) -> String {
    format!("{idx}\n00:00:{start_s},000 --> 00:00:{end_s},000\n{text}\n\n")
}

mod deliverables;
mod locking;
mod records;
mod stitch_plan;
