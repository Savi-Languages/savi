use super::*;

/// Filesystem-safe, **deterministic** key for an episode id. The SAME
/// `episode_id` always maps to the SAME key (and thus the same working dir),
/// which is what makes resume work: `capture/start` for an episode whose dir
/// already exists reopens it. Path-unsafe characters (`/`, `\`, `:`, control
/// chars, and a handful of shell/Windows-reserved glyphs) collapse to a
/// single `_`; the result is never empty and never `.`/`..`.
///
/// This is the working-dir name (one path component) — it intentionally
/// strips ALL slashes, unlike [`sanitize`] (which keeps spaces/unicode for
/// human-facing show/episode folder names but is still single-level).
pub fn safe(episode_id: &str) -> String {
    let mut out = String::with_capacity(episode_id.len());
    let mut last_underscore = false;
    for ch in episode_id.chars() {
        // Allow ASCII alphanumerics, `.`, `-`, and `_`; replace everything
        // else (path separators, `:`, control chars, unicode, spaces) with a
        // single `_`. Keeping `.` here is fine — we reject the pure "." / ".."
        // results below — and it preserves readability of ids like
        // "host:slug.v2".
        let keep =
            ch.is_ascii_alphanumeric() || ch == '.' || ch == '-' || ch == '_';
        if keep {
            out.push(ch);
            last_underscore = false;
        } else if !last_underscore {
            out.push('_');
            last_underscore = true;
        }
    }
    // A leading dot would let "." / ".." (or ".foo" hidden dirs) slip through;
    // collapse a fully-dotted or empty result to a stable placeholder.
    if out.is_empty() || out.chars().all(|c| c == '.') {
        return "_".to_string();
    }
    out
}

/// Sanitize a human-facing label (show or episode title) into a single-level
/// filesystem name. Unlike [`safe`], this KEEPS spaces and unicode (Japanese
/// titles must survive) — it only strips/replaces what the filesystem or the
/// one-level library layout can't tolerate: path separators (`/`, `\`), the
/// Windows-hostile `:`, a leading dot (would hide the file / create `..`),
/// and any control characters. Trailing whitespace/dots are trimmed. An empty
/// result returns `None` so callers can fall back (`Unknown Show` / captureId).
pub fn sanitize(label: &str) -> Option<String> {
    let replaced: String = label
        .chars()
        .map(|ch| {
            if ch == '/' || ch == '\\' || ch == ':' || ch.is_control() {
                ' '
            } else {
                ch
            }
        })
        .collect();
    // Trim surrounding whitespace and leading dots (so ".." / ".hidden" can't
    // appear as a component). Trailing dots/spaces are stripped too (Windows
    // forbids them on a name's tail).
    let trimmed = replaced
        .trim()
        .trim_start_matches('.')
        .trim_matches(|c: char| c.is_whitespace())
        .trim_end_matches('.')
        .trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// The manifest key for a client-supplied `segment_id` in a given generation.
///
/// Generation 0 is verbatim, so a fresh capture (and every manifest written
/// before generations existed) is unchanged on disk.
pub fn segment_key(generation: u32, segment_id: &str) -> String {
    if generation == 0 {
        segment_id.to_string()
    } else {
        format!("g{generation}-{segment_id}")
    }
}

/// Inverse of [`segment_key`] — the id the CLIENT knows this segment by.
///
/// Required, not cosmetic: `playback-state` reports the open segment back, and
/// the client compares it against its own id. Answer `g2-s0` to a client that
/// said `s0` and it sees a permanent mismatch, re-anchors, gets another
/// mismatch, and shreds the capture into fragments.
pub fn client_segment_id(generation: u32, key: &str) -> String {
    if generation == 0 {
        return key.to_string();
    }
    key.strip_prefix(&format!("g{generation}-"))
        .unwrap_or(key)
        .to_string()
}
