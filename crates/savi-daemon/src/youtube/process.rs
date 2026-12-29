use super::*;

/// `yt-dlp -J --skip-download` for one video.
pub fn probe(video_id: &str) -> Result<VideoMeta, YoutubeError> {
    let mut cmd = crate::proc::tool("yt-dlp");
    cmd.args([
        "-J",
        "--skip-download",
        "--no-playlist",
        "--no-warnings",
        "--",
    ])
    .arg(canonical_url(video_id));
    let stdout = run(cmd)?;
    parse_metadata(&stdout)
}

/// Download the chosen caption track and the audio into `dir`.
///
/// Audio is extracted to m4a — the same container `condense` writes, and the
/// one WebKit will actually play (see the daemon's audio/mp4 content-type
/// fix). Captions come down as WebVTT, which `condense::parse_subtitles`
/// already handles, tags and all.
pub fn download(
    video_id: &str,
    track: &TrackChoice,
    dir: &Path,
) -> Result<(PathBuf, PathBuf), YoutubeError> {
    // Validate the tier before touching the filesystem or the network: a
    // refused track must leave nothing behind.
    let sub_flag = sub_flag_for(track)?;

    std::fs::create_dir_all(dir).map_err(|e| YoutubeError::Io {
        path: dir.to_path_buf(),
        source: e,
    })?;

    let mut cmd = base_download_command(sub_flag, &track.lang_tag, dir);
    cmd.args(["-f", "bestaudio/best", "-x", "--audio-format", "m4a"]);
    finish_download(cmd, video_id)?;

    let audio = find_output(dir, video_id, &["m4a"]).ok_or(
        YoutubeError::MissingOutput {
            what: "audio",
            dir: dir.to_path_buf(),
        },
    )?;
    // yt-dlp names subtitles `<id>.<lang>.vtt` and may normalize the tag, so
    // match on extension rather than reconstructing the name.
    let subtitle = find_output(dir, video_id, &["vtt", "srt"]).ok_or(
        YoutubeError::MissingOutput {
            what: "subtitle",
            dir: dir.to_path_buf(),
        },
    )?;
    Ok((audio, subtitle))
}

/// Download only the caption track — no audio, no video.
///
/// Useful for inspecting what a video's captions actually look like before
/// committing to a multi-megabyte fetch, and for testing the normalization path
/// against live YouTube ASR without pulling audio.
pub fn download_subtitles_only(
    video_id: &str,
    track: &TrackChoice,
    dir: &Path,
) -> Result<PathBuf, YoutubeError> {
    let sub_flag = sub_flag_for(track)?;
    std::fs::create_dir_all(dir).map_err(|e| YoutubeError::Io {
        path: dir.to_path_buf(),
        source: e,
    })?;

    let mut cmd = base_download_command(sub_flag, &track.lang_tag, dir);
    cmd.arg("--skip-download");
    finish_download(cmd, video_id)?;

    find_output(dir, video_id, &["vtt", "srt"]).ok_or(
        YoutubeError::MissingOutput {
            what: "subtitle",
            dir: dir.to_path_buf(),
        },
    )
}

/// The `--write-subs` / `--write-auto-subs` flag for a tier. Asking for exactly
/// one kind means yt-dlp cannot quietly substitute the other and hand us text
/// at a trust tier we did not choose.
fn sub_flag_for(track: &TrackChoice) -> Result<&'static str, YoutubeError> {
    match track.trust {
        CaptionTrust::Human => Ok("--write-subs"),
        CaptionTrust::Auto => Ok("--write-auto-subs"),
        CaptionTrust::AutoTranslated => Err(YoutubeError::TranslatedRefused {
            lang: track.lang_tag.clone(),
            from: None,
        }),
    }
}

/// Flags common to every download: one video, one caption track, output named
/// by video id under `dir`.
fn base_download_command(
    sub_flag: &str,
    lang_tag: &str,
    dir: &Path,
) -> Command {
    let mut cmd = crate::proc::tool("yt-dlp");
    cmd.args(["--no-playlist", "--no-warnings", "--no-progress"])
        .args([
            sub_flag,
            "--sub-format",
            "vtt/best",
            "--sub-langs",
            lang_tag,
        ])
        .arg("-o")
        .arg(dir.join("%(id)s.%(ext)s"));
    cmd
}

/// Append the URL terminator + canonical URL and run. Kept separate so the URL
/// is always last and always built from the validated id.
fn finish_download(
    mut cmd: Command,
    video_id: &str,
) -> Result<(), YoutubeError> {
    cmd.arg("--").arg(canonical_url(video_id));
    run(cmd).map(|_| ())
}

/// First file in `dir` named `<video_id>…` with one of `exts`.
pub(super) fn find_output(
    dir: &Path,
    video_id: &str,
    exts: &[&str],
) -> Option<PathBuf> {
    let mut hits: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(OsStr::to_str)
                .is_some_and(|n| n.starts_with(video_id))
                && p.extension().and_then(OsStr::to_str).is_some_and(|e| {
                    exts.iter().any(|w| w.eq_ignore_ascii_case(e))
                })
        })
        .collect();
    hits.sort();
    hits.into_iter().next()
}

/// Probe, choose a track, then download. The blocking whole — callers run it
/// on a blocking thread.
pub fn fetch(
    video_id: &str,
    want_lang: &str,
    allow_auto: bool,
    dir: &Path,
) -> Result<YoutubeFetch, YoutubeError> {
    let meta = probe(video_id)?;
    let track = choose_track(&meta, want_lang, allow_auto)?;
    let (audio_path, subtitle_path) = download(video_id, &track, dir)?;
    Ok(YoutubeFetch {
        audio_path,
        subtitle_path,
        meta,
        track,
    })
}

fn run(mut cmd: Command) -> Result<String, YoutubeError> {
    let output = cmd.output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            YoutubeError::YtDlpNotFound
        } else {
            YoutubeError::Spawn(e)
        }
    })?;
    if !output.status.success() {
        return Err(YoutubeError::YtDlp {
            status: output.status.code().unwrap_or(-1),
            stderr: tail(&String::from_utf8_lossy(&output.stderr)),
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// yt-dlp stderr can be long; the cause is at the end.
fn tail(stderr: &str) -> String {
    const MAX_LEN: usize = 2000;
    let trimmed = stderr.trim();
    if trimmed.len() <= MAX_LEN {
        return trimmed.to_string();
    }
    let mut cut = trimmed.len() - MAX_LEN;
    while !trimmed.is_char_boundary(cut) {
        cut += 1;
    }
    format!("… {}", &trimmed[cut..])
}
