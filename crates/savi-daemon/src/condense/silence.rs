use super::*;

/// Below this level counts as silence. Deliberately near digital zero: the
/// failure this guards against records EXACT zeros (a muted tab, a tap that
/// lost its process), and a lenient threshold would start discarding quietly
/// delivered real dialogue.
const SILENCE_DB: i32 = -60;

/// Ignore silences shorter than this. Pauses inside natural speech are common
/// and must not fragment a line's coverage; only dead air matters here.
const SILENCE_MIN_S: f64 = 1.5;

/// Media-time ranges of `audio_path` that are effectively silent.
///
/// `None` when ffmpeg could not be asked — the caller then keeps whatever
/// coverage it had, because losing audio is worse than keeping silence.
pub fn silent_ranges(audio_path: &Path) -> Option<Vec<(i64, i64)>> {
    let mut cmd = crate::proc::tool("ffmpeg");
    cmd.args(["-hide_banner", "-nostdin", "-i"])
        .arg(audio_path)
        .args([
            "-af",
            &format!("silencedetect=noise={SILENCE_DB}dB:d={SILENCE_MIN_S}"),
            "-f",
            "null",
            "-",
        ]);
    let out = cmd.output().ok()?;
    Some(parse_silencedetect(&String::from_utf8_lossy(&out.stderr)))
}

/// Pull `(start_ms, end_ms)` pairs out of ffmpeg's `silencedetect` output.
///
/// A trailing `silence_start` with no matching `silence_end` means the file
/// ends in silence; it is closed by the caller's clamp rather than dropped,
/// since a silent tail is exactly the partial-capture case.
pub fn parse_silencedetect(stderr: &str) -> Vec<(i64, i64)> {
    let mut out: Vec<(i64, i64)> = Vec::new();
    let mut open: Option<i64> = None;
    for line in stderr.lines() {
        if let Some(rest) = line.split("silence_start:").nth(1) {
            if let Ok(sec) =
                rest.split_whitespace().next().unwrap_or("").parse::<f64>()
            {
                open = Some((sec * 1000.0).round() as i64);
            }
        } else if let Some(rest) = line.split("silence_end:").nth(1) {
            if let Ok(sec) =
                rest.split_whitespace().next().unwrap_or("").parse::<f64>()
            {
                if let Some(start) = open.take() {
                    out.push((start, (sec * 1000.0).round() as i64));
                }
            }
        }
    }
    if let Some(start) = open {
        out.push((start, i64::MAX));
    }
    out
}
