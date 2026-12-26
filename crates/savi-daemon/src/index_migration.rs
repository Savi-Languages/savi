//! One-off, in-app: give local library audio the up-front `sidx` index
//! (`condense::FRAGMENT_ARGS`, 0.76.6).
//!
//! Episodes written from 0.29.0 to 0.76.5 are fragmented MP4 whose empty CMAF
//! `moov` says "duration 0" and whose only index (`mfra`) sits at the end. A
//! browser streaming one cannot learn its length or seek ahead without reading
//! every fragment first. `fmp4_index::insert_sidx` adds a grouped `sidx` and
//! changes nothing else: every original byte is kept, the trailing `mfra`'s
//! offsets are shifted to match, and the audio decodes to the same PCM. No
//! ffmpeg needed.
//!
//! Runs in the background once per daemon start, one file at a time. Only the
//! PRIMARY library is touched: extra library sources may be shared or another
//! person's, and are not ours to rewrite. Only files in the old fragmented
//! format are converted; plain (unfragmented) MP4s are left exactly as they
//! are, as are files already indexed. The Drive copies are migrated by the
//! desktop client (apps/desktop/src/fragmentMigration.ts), which holds the
//! Drive credential this daemon never does.
//!
//! Safety, per file: converted BESIDE the original, verified (indexed
//! structure, same duration), and only then renamed over it — atomic on one
//! filesystem. Any failure leaves the original untouched and is retried on the
//! next start. A file modified recently may still be being written (a
//! condense, a capture) and is left for a later run.

use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Files touched more recently than this may still be being written.
pub const MIN_AGE: Duration = Duration::from_secs(10 * 60);
/// Let the daemon finish starting up (and the user start listening) first.
pub const STARTUP_DELAY: Duration = Duration::from_secs(60);
/// A breather between files: this is background work on a machine someone is
/// using, and an always-on tray app must not spike for minutes at a time.
const PAUSE_BETWEEN: Duration = Duration::from_millis(250);
/// The converted copy's name while it is being written and verified. Never an
/// `.m4a` extension, so nothing (including this walk) mistakes it for audio.
const TMP_SUFFIX: &str = ".indexing.tmp";
/// Durations must agree this closely — a stream copy gives the same length to
/// the sample; anything more is a truncated or broken write.
const DURATION_TOLERANCE_MS: i64 = 50;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Report {
    pub converted: usize,
    pub already_indexed: usize,
    /// Plain MP4s and anything else that is not the old fragmented format.
    pub not_applicable: usize,
    pub too_recent: usize,
    pub failed: usize,
}

/// The layout of an MP4, read from its top-level box headers only (seeks, no
/// full read — library files are many MB).
#[derive(Debug, PartialEq, Eq)]
enum Layout {
    Indexed,
    /// Fragmented, no `sidx` before the first fragment: the format to convert.
    Unindexed,
    Other,
}

fn layout_of(path: &Path) -> std::io::Result<Layout> {
    let mut f = fs::File::open(path)?;
    let len = f.metadata()?.len();
    let mut off = 0u64;
    let mut sidx = false;
    let mut head = [0u8; 8];
    while off + 8 <= len {
        f.seek(SeekFrom::Start(off))?;
        f.read_exact(&mut head)?;
        let size32 =
            u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as u64;
        let size = match size32 {
            0 => len - off, // box runs to the end of the file
            1 => {
                let mut large = [0u8; 8];
                f.read_exact(&mut large)?;
                u64::from_be_bytes(large)
            }
            n => n,
        };
        match &head[4..8] {
            b"sidx" => sidx = true,
            b"moof" => {
                return Ok(if sidx {
                    Layout::Indexed
                } else {
                    Layout::Unindexed
                })
            }
            _ => {}
        }
        if size < 8 {
            return Ok(Layout::Other);
        }
        off += size;
    }
    Ok(Layout::Other)
}

fn tmp_path_for(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(TMP_SUFFIX);
    path.with_file_name(name)
}

/// Every `.m4a` under `root`, recursively; deletes leftover temp files from an
/// interrupted run on the way — only stale ones, since a condense finishing
/// right now writes its own (`condense::index_in_place`).
fn collect(root: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_symlink() {
            continue; // never follow out of the library
        } else if ft.is_dir() {
            collect(&path, out);
        } else if path.to_string_lossy().ends_with(TMP_SUFFIX) {
            let stale = mtime(&path)
                .and_then(|m| SystemTime::now().duration_since(m).ok())
                .is_some_and(|age| age >= MIN_AGE);
            if stale {
                let _ = fs::remove_file(&path);
            }
        } else if path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("m4a"))
        {
            out.push(path);
        }
    }
}

fn mtime(path: &Path) -> Option<SystemTime> {
    fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// Convert one file in place. `Err` leaves the original untouched.
fn index_one(root: &Path, path: &Path) -> Result<(), String> {
    let relative = path
        .strip_prefix(root)
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    let Some((stem, _)) = relative.rsplit_once('.') else {
        return Err("unrecognized recording path".into());
    };
    let id = stem.strip_suffix(".recap").unwrap_or(stem);
    let find_capture = || -> Result<Option<String>, String> {
        if let Some(staging) = relative
            .strip_prefix(".episodes/")
            .or_else(|| relative.strip_prefix(".capture/"))
        {
            return Ok(staging.split('/').next().map(str::to_owned));
        }
        crate::episode_store::EpisodeStore::find_by_library_id(root, id)
            .map(|store| store.map(|store| store.capture_id().to_owned()))
            .map_err(|e| e.to_string())
    };
    let capture = find_capture()?;
    let lock =
        crate::episode_store::store_lock(capture.as_deref().unwrap_or(id));
    let _serialized = lock.lock();
    if find_capture()? != capture {
        return Err("recording changed during conversion".into());
    }
    let before = mtime(path);
    let tmp = tmp_path_for(path);
    let result = (|| {
        let bytes = fs::read(path).map_err(|e| format!("read: {e}"))?;
        let indexed = crate::fmp4_index::insert_sidx(&bytes)
            .map_err(|e| format!("index: {e:?}"))?;
        fs::write(&tmp, &indexed).map_err(|e| format!("write: {e}"))?;
        if layout_of(&tmp).map_err(|e| e.to_string())? != Layout::Indexed {
            return Err("output is not an indexed fragmented MP4".into());
        }
        let (a, b) = (
            crate::condense::probe_duration_ms(path),
            crate::condense::probe_duration_ms(&tmp),
        );
        match (a, b) {
            (Some(a), Some(b)) if (a - b).abs() <= DURATION_TOLERANCE_MS => {}
            _ => return Err(format!("duration changed: {a:?} -> {b:?}")),
        }
        // Written to while we worked (a re-condense): its new content wins;
        // the next start converts that.
        if mtime(path) != before {
            return Err("source changed during conversion".into());
        }
        fs::rename(&tmp, path).map_err(|e| format!("rename: {e}"))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// Convert every old-format file under `root` that is older than `min_age`.
/// Blocking; run it off the async runtime.
pub fn migrate_library(root: &Path, min_age: Duration) -> Report {
    let mut files = Vec::new();
    collect(root, &mut files);
    let mut report = Report::default();
    let now = SystemTime::now();
    for path in files {
        match layout_of(&path) {
            Ok(Layout::Indexed) => report.already_indexed += 1,
            Ok(Layout::Other) => report.not_applicable += 1,
            Err(_) => report.failed += 1,
            Ok(Layout::Unindexed) => {
                let recent = mtime(&path)
                    .and_then(|m| now.duration_since(m).ok())
                    .is_none_or(|age| age < min_age);
                if recent {
                    report.too_recent += 1;
                    continue;
                }
                match index_one(root, &path) {
                    Ok(()) => report.converted += 1,
                    Err(_) => report.failed += 1,
                }
                std::thread::sleep(PAUSE_BETWEEN);
            }
        }
    }
    report
}

/// Spawn the one-off background pass for this daemon start.
pub fn spawn(library_dir: PathBuf) {
    tokio::spawn(async move {
        tokio::time::sleep(STARTUP_DELAY).await;
        let report = tokio::task::spawn_blocking(move || {
            migrate_library(&library_dir, MIN_AGE)
        })
        .await;
        if let Ok(r) = report {
            if r.converted + r.failed + r.too_recent > 0 {
                eprintln!(
                    "savi: audio index migration — {} converted, {} already \
                         indexed, {} deferred (recent), {} failed",
                    r.converted, r.already_indexed, r.too_recent, r.failed
                );
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tool_on_path(tool: &str) -> bool {
        crate::proc::tool(tool)
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    fn ffmpeg(args: &[&str], out: &Path) {
        let status = crate::proc::tool("ffmpeg")
            .args(["-hide_banner", "-nostdin", "-loglevel", "error", "-y"])
            .args(args)
            .arg(out)
            .status()
            .unwrap();
        assert!(status.success());
    }

    fn pcm(path: &Path) -> Vec<u8> {
        crate::proc::tool("ffmpeg")
            .args(["-v", "error", "-i"])
            .arg(path)
            .args(["-f", "s16le", "-ac", "1", "-"])
            .output()
            .unwrap()
            .stdout
    }

    /// A library with one file of every kind, all made old enough to touch.
    fn library() -> (tempfile::TempDir, PathBuf, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let tone = dir.path().join("tone.wav");
        ffmpeg(&["-f", "lavfi", "-i", "sine=f=440:d=7"], &tone);
        let old = dir.path().join("ep.m4a");
        ffmpeg(
            &[
                "-i",
                tone.to_str().unwrap(),
                "-c:a",
                "aac",
                "-movflags",
                "+cmaf",
                "-frag_duration",
                "2000000",
            ],
            &old,
        );
        let nested = dir.path().join(".episodes").join("cap-1");
        fs::create_dir_all(&nested).unwrap();
        let indexed = nested.join("condensed.m4a");
        fs::write(
            &indexed,
            crate::fmp4_index::insert_sidx(&fs::read(&old).unwrap()).unwrap(),
        )
        .unwrap();
        let plain = dir.path().join("plain.m4a");
        ffmpeg(
            &[
                "-i",
                tone.to_str().unwrap(),
                "-c:a",
                "aac",
                "-movflags",
                "+faststart",
            ],
            &plain,
        );
        fs::remove_file(&tone).unwrap();
        (dir, old, indexed, plain)
    }

    #[test]
    fn converts_only_the_old_fragmented_format_and_keeps_the_audio() {
        if !tool_on_path("ffmpeg") || !tool_on_path("ffprobe") {
            eprintln!(
                "skipping \
                 converts_only_the_old_fragmented_format_and_keeps_the_audio: \
                 no ffmpeg/ffprobe"
            );
            return;
        }
        let (dir, old, indexed, plain) = library();
        let old_pcm = pcm(&old);
        let indexed_bytes = fs::read(&indexed).unwrap();
        let plain_bytes = fs::read(&plain).unwrap();
        // A leftover from a run that was killed mid-file.
        let leftover = tmp_path_for(&old);
        fs::write(&leftover, b"half-written").unwrap();
        let hour_ago = SystemTime::now() - Duration::from_secs(3600);
        fs::File::options()
            .write(true)
            .open(&leftover)
            .unwrap()
            .set_modified(hour_ago)
            .unwrap();
        // One being written right now by a condense must be left alone.
        let in_flight = dir.path().join("fresh.m4a.indexing.tmp");
        fs::write(&in_flight, b"being written").unwrap();

        let report = migrate_library(dir.path(), Duration::ZERO);
        assert_eq!(
            report,
            Report {
                converted: 1,
                already_indexed: 1,
                not_applicable: 1,
                too_recent: 0,
                failed: 0
            }
        );
        assert_eq!(layout_of(&old).unwrap(), Layout::Indexed);
        assert_eq!(pcm(&old), old_pcm, "the remux changed the audio");
        assert_eq!(
            fs::read(&indexed).unwrap(),
            indexed_bytes,
            "an indexed file must not be rewritten"
        );
        assert_eq!(
            fs::read(&plain).unwrap(),
            plain_bytes,
            "a plain MP4 must be left alone"
        );
        assert!(!leftover.exists(), "leftover temp file not cleaned up");
        assert!(
            in_flight.exists(),
            "a fresh temp file belongs to a writer in progress"
        );

        // A second run is a no-op.
        let again = migrate_library(dir.path(), Duration::ZERO);
        assert_eq!(again.converted, 0);
        assert_eq!(again.already_indexed, 2);
    }

    #[test]
    fn leaves_recent_files_for_a_later_run() {
        if !tool_on_path("ffmpeg") || !tool_on_path("ffprobe") {
            eprintln!(
                "skipping leaves_recent_files_for_a_later_run: no \
                 ffmpeg/ffprobe"
            );
            return;
        }
        let (dir, old, _, _) = library();
        let report = migrate_library(dir.path(), Duration::from_secs(3600));
        assert_eq!(report.too_recent, 1);
        assert_eq!(report.converted, 0);
        assert_eq!(layout_of(&old).unwrap(), Layout::Unindexed);
    }

    #[test]
    fn a_failed_conversion_leaves_the_original_untouched() {
        if !tool_on_path("ffmpeg") || !tool_on_path("ffprobe") {
            eprintln!(
                "skipping \
                 a_failed_conversion_leaves_the_original_untouched: no \
                 ffmpeg/ffprobe"
            );
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        // Looks like the old format up to the first fragment, then garbage.
        let bad = dir.path().join("bad.m4a");
        let mut bytes =
            b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\x00\x00\x00\x10moof"
                .to_vec();
        bytes.extend_from_slice(b"not an mp4 at all");
        fs::write(&bad, &bytes).unwrap();
        let report = migrate_library(dir.path(), Duration::ZERO);
        assert_eq!(report.failed, 1);
        assert_eq!(fs::read(&bad).unwrap(), bytes);
        assert!(!tmp_path_for(&bad).exists());
    }

    #[test]
    fn layout_reads_box_headers_including_64_bit_sizes() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("x.m4a");
        // ftyp, then a "large size" free box (size field 1 + 64-bit size 24),
        // then sidx, then moof.
        let mut b = b"\x00\x00\x00\x0cftypM4A ".to_vec();
        b.extend_from_slice(
            b"\x00\x00\x00\x01free\x00\x00\x00\x00\x00\x00\x00\x18\
              \x00\x00\x00\x00\x00\x00\x00\x00",
        );
        b.extend_from_slice(b"\x00\x00\x00\x08sidx\x00\x00\x00\x08moof");
        fs::write(&p, &b).unwrap();
        assert_eq!(layout_of(&p).unwrap(), Layout::Indexed);
        fs::write(&p, b"\x00\x00\x00\x00moov").unwrap();
        assert_eq!(layout_of(&p).unwrap(), Layout::Other);
    }
}
