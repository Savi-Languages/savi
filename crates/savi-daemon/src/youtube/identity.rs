use super::*;

/// Extract the 11-character video id from any common YouTube URL shape, or
/// accept a bare id.
///
/// Everything downstream is built from this id, never from the caller's
/// string: [`canonical_url`] reconstructs the URL we actually hand `yt-dlp`.
/// That is deliberate. The daemon binds loopback, but loopback is not a trust
/// boundary — any local process, and via CSRF any website the user visits, can
/// POST here. Reconstructing from a validated id means caller text can never
/// reach the child process, so it cannot smuggle a `yt-dlp` flag, a
/// `file://`/local path, or a playlist expansion.
pub fn extract_video_id(input: &str) -> Result<String, YoutubeError> {
    let raw = input.trim();
    let bad = || YoutubeError::NotAYoutubeUrl(raw.to_string());
    if raw.is_empty() {
        return Err(bad());
    }
    if is_video_id(raw) {
        return Ok(raw.to_string());
    }

    // Strip scheme, then split host / path / query without a URL crate.
    let after_scheme = raw
        .strip_prefix("https://")
        .or_else(|| raw.strip_prefix("http://"))
        .or_else(|| raw.strip_prefix("//"))
        .unwrap_or(raw);
    let (authority, path_and_query) = match after_scheme.find('/') {
        Some(i) => (&after_scheme[..i], &after_scheme[i + 1..]),
        None => (after_scheme, ""),
    };
    let host = authority.split('@').next_back().unwrap_or(authority);
    let host = host.split(':').next().unwrap_or(host).to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let (path, query) = match path_and_query.split_once('?') {
        Some((p, q)) => (p, q),
        None => (path_and_query, ""),
    };

    let candidate = match host {
        // youtu.be/<id>
        "youtu.be" => path.split('/').next().unwrap_or(""),
        "youtube.com"
        | "m.youtube.com"
        | "music.youtube.com"
        | "youtube-nocookie.com" => {
            let mut segments = path.split('/');
            match segments.next().unwrap_or("") {
                // /watch?v=<id> — `v` is the only param we read; a `list=`
                // alongside it is ignored and `--no-playlist` enforces that.
                "watch" => query_param(query, "v").unwrap_or(""),
                // /shorts/<id>, /embed/<id>, /live/<id>, /v/<id>
                "shorts" | "embed" | "live" | "v" => {
                    segments.next().unwrap_or("")
                }
                _ => "",
            }
        }
        _ => return Err(bad()),
    };

    if is_video_id(candidate) {
        Ok(candidate.to_string())
    } else {
        Err(bad())
    }
}

/// YouTube video ids are exactly 11 chars of `[A-Za-z0-9_-]`.
fn is_video_id(s: &str) -> bool {
    s.len() == 11
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn query_param<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query.split('&').find_map(|pair| {
        pair.split_once('=')
            .filter(|(k, _)| *k == key)
            .map(|(_, v)| v)
    })
}

/// The only URL form we ever hand to `yt-dlp`.
pub fn canonical_url(video_id: &str) -> String {
    format!("https://www.youtube.com/watch?v={video_id}")
}

/// A library-safe episode id for a video. Prefixed so it can never begin with
/// `-` (video ids can), which would otherwise read as a flag to any CLI the
/// resulting filename is passed to.
pub fn default_episode_id(video_id: &str) -> String {
    format!("yt-{video_id}")
}

// ── Track selection ──────────────────────────────────────────────────────
