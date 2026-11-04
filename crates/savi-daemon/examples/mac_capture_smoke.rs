//! Manual smoke test for the macOS Core Audio tap adapter.
//!
//! Run with audio playing somewhere on the system:
//!
//! ```sh
//! cargo run -p savi-daemon --example mac_capture_smoke
//! ```
//!
//! The first run triggers the macOS system-audio recording permission
//! prompt; when launched from a terminal the grant attaches to that
//! terminal app. `peak` > 0 confirms real audio made it through (silence
//! still produces zero-valued chunks).

#[cfg(target_os = "macos")]
fn main() {
    use savi_daemon::tap::{CaptureSource, CoreAudioTapSource};

    let mut source = CoreAudioTapSource::new();
    if let Err(err) = source.start() {
        eprintln!("failed to start capture: {err}");
        std::process::exit(1);
    }
    println!("capturing system audio for 5 seconds — play something...");

    let mut chunks = 0usize;
    let mut samples = 0usize;
    let mut rate = 0u32;
    let mut peak = 0.0f32;
    for _ in 0..250 {
        if let Some(chunk) = source.poll_chunk() {
            chunks += 1;
            samples += chunk.samples.len();
            rate = chunk.sample_rate_hz;
            peak = chunk.samples.iter().fold(peak, |m, s| m.max(s.abs()));
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let dropped = source.dropped_buffers();
    source.stop();

    println!(
        "chunks={chunks} samples={samples} rate={rate}Hz seconds={:.2} \
             peak={peak:.4} dropped={dropped}",
        if rate > 0 {
            samples as f64 / rate as f64
        } else {
            0.0
        }
    );
    if chunks == 0 {
        eprintln!("no chunks captured — was the permission denied?");
        std::process::exit(1);
    }
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("this smoke test is macOS-only");
}
