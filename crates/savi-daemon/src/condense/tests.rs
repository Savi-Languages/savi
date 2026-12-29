use super::*;

use std::fs;

use std::path::{Path, PathBuf};

// ── Subtitle parsing ─────────────────────────────────────────────────
// The parser itself lives (and is tested) in savi-core::subtitle; here
// only the error mapping into CondenseError is daemon behaviour.

#[test]
fn parse_errors_surface_as_condense_parse() {
    let srt = "1\n00:00:oops,000 --> 00:00:02,000\nBad\n";
    let err = parse_subtitles(srt).unwrap_err();
    assert!(matches!(err, CondenseError::Parse(_)), "got: {err:?}");
}

// ── Span merging ─────────────────────────────────────────────────────

fn sub(index: usize, start_ms: i64, end_ms: i64) -> SubtitleLine {
    SubtitleLine {
        index,
        start_ms,
        end_ms,
        text: format!("line {index}"),
    }
}

/// Three well-separated lines: a partial capture covers some, not all.
fn ranged_lines() -> Vec<SubtitleLine> {
    vec![
        sub(0, 0, 2000),
        sub(1, 10_000, 12_000),
        sub(2, 100_000, 102_000),
    ]
}

fn kept_indexes(kept: &[SubtitleLine]) -> Vec<usize> {
    kept.iter().map(|l| l.index).collect()
}

/// Two lines inside one merged span + a third in its own span.
fn sidecar_fixture() -> (Vec<SubtitleLine>, Vec<Span>) {
    let lines =
        vec![sub(0, 1000, 2000), sub(1, 2500, 3500), sub(2, 7000, 8000)];
    let spans = merge_spans(&lines, None);
    assert_eq!(
        spans,
        vec![
            Span {
                start_ms: 750,
                end_ms: 3750
            },
            Span {
                start_ms: 6750,
                end_ms: 8250
            }
        ]
    );
    (lines, spans)
}

/// Mirrors the decision made at the empty-spans branch in `condense_take`.
fn span_failure(covered_ranges: Option<&[(i64, i64)]>) -> CondenseError {
    if covered_ranges.is_some_and(|r| !r.is_empty()) {
        CondenseError::NoAudibleAudio
    } else {
        CondenseError::NoSpans
    }
}

fn tool_on_path(tool: &str) -> bool {
    crate::proc::tool(tool)
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Scratch space under the workspace target dir (kept inside the repo so
/// sandboxed test runs never write outside it). Unique per test.
fn test_scratch_dir(tag: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/condense-test-scratch")
        .join(format!("{tag}-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// Generate a `secs`-long 440 Hz test tone with ffmpeg.
fn gen_tone(dir: &Path, secs: u32) -> PathBuf {
    let path = dir.join("tone.m4a");
    let output = crate::proc::tool("ffmpeg")
        .args(["-hide_banner", "-nostdin", "-y", "-f", "lavfi", "-i"])
        .arg(format!("sine=frequency=440:duration={secs}"))
        .args(["-c:a", "aac"])
        .arg(&path)
        .output()
        .expect("spawn ffmpeg for test tone");
    assert!(
        output.status.success(),
        "tone generation failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    path
}

/// Read an MP4's top-level box types, in order.
fn box_types(path: &Path) -> Vec<String> {
    let d = fs::read(path).expect("read mp4");
    let (mut off, mut out) = (0usize, Vec::new());
    while off + 8 <= d.len() {
        let sz =
            u32::from_be_bytes([d[off], d[off + 1], d[off + 2], d[off + 3]])
                as usize;
        if sz < 8 {
            break;
        }
        out.push(String::from_utf8_lossy(&d[off + 4..off + 8]).into_owned());
        off += sz;
    }
    out
}

mod ffmpeg;
mod fragment;
mod pipeline;
mod ranges;
mod sidecar;
mod silence;
