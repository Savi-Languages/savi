use super::*;

#[test]
fn idle_sweep_does_not_block_activity_while_a_segment_is_closing() {
    use std::sync::{mpsc, Arc};
    use std::time::{Duration, Instant};

    let dir = tempfile::tempdir().unwrap();
    let manager = Arc::new(CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: dir.path().join(".capture"),
    });
    // Hold the SECOND lock. A correctly ordered sweep must visibly own
    // sessions while waiting here. We require that positive observation,
    // rather than passing because a starved worker did nothing for 200 ms.
    let activity = manager.activity.lock().unwrap();
    let (started_tx, started_rx) = mpsc::channel();
    let sweep_manager = Arc::clone(&manager);
    let sweep = std::thread::spawn(move || {
        started_tx.send(()).unwrap();
        sweep_manager.idle_ids(Duration::from_secs(90 * 60))
    });
    started_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    let until = Instant::now() + Duration::from_secs(5);
    let mut sessions_owned = false;
    while Instant::now() < until {
        if manager.sessions.try_lock().is_err() {
            sessions_owned = true;
            break;
        }
        std::thread::yield_now();
    }
    // Clean up even on a regression, so a reversed order fails instead
    // of hanging the suite. Scheduler starvation can fail, never pass.
    drop(activity);
    assert!(sweep.join().unwrap().is_empty());
    assert!(
        sessions_owned,
        "idle sweep must acquire sessions before waiting for activity"
    );
}

fn meta(id: &str, at_ms: i64, rate: f32) -> SegmentMeta {
    SegmentMeta {
        segment_id: id.into(),
        media_time_ms: at_ms,
        rate,
        path: PathBuf::from(format!("/tmp/{id}.webm")),
        bytes: 1,
    }
}

fn timed(id: &str, at_ms: i64, rate: f32, audio_ms: i64) -> TimedSegment {
    TimedSegment {
        meta: meta(id, at_ms, rate),
        audio_ms,
    }
}

/// (media start, media end, segment name) per clip — for rate-1 plans
/// where media length equals the trimmed wall-clock length.
fn clip_ranges(plan: &[StitchStep]) -> Vec<(i64, i64, String)> {
    plan.iter()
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

fn ffmpeg_available() -> bool {
    crate::proc::tool("ffmpeg")
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn mean_volume_db(wav: &Path, start_s: f64, end_s: f64) -> Option<f64> {
    let out = crate::proc::tool("ffmpeg")
        .arg("-i")
        .arg(wav)
        .args([
            "-af",
            &format!("atrim=start={start_s}:end={end_s},volumedetect"),
            "-f",
            "null",
            "-",
        ])
        .output()
        .ok()?;
    let stderr = String::from_utf8_lossy(&out.stderr);
    stderr
        .split("mean_volume:")
        .nth(1)?
        .split_whitespace()
        .next()?
        .parse::<f64>()
        .ok()
}

fn manager_at(root: &Path) -> CaptureManager {
    CaptureManager::new(root)
}

mod concurrent_finish;
mod finish_media;
mod finish_validation;
mod identity;
mod live_clips;
mod manager;
mod manifest_compatibility;
mod recovery;
mod stitch_media;
mod stitch_plan;
