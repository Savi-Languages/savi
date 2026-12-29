use super::*;

/// Pick the caption track for `want`, or explain why none is usable.
///
/// Preference order within a tier: exact tag match, then the shortest tag
/// sharing the base subtag (`ja` beats `ja-Hira`; `es` beats `es-419`) so we
/// land on the plain track rather than a variant. Human captions always beat
/// automatic ones, even when only a variant tag matches.
///
/// `allow_auto` gates [`CaptionTrust::Auto`]. Nothing gates
/// [`CaptionTrust::AutoTranslated`] — it is always refused.
pub fn choose_track(
    meta: &VideoMeta,
    want: &str,
    allow_auto: bool,
) -> Result<TrackChoice, YoutubeError> {
    let want_base = base_lang(want);

    if let Some(tag) = best_tag(&meta.manual_langs, &want_base) {
        return Ok(TrackChoice {
            lang_tag: tag,
            trust: CaptionTrust::Human,
        });
    }

    let Some(tag) = best_tag(&meta.auto_langs, &want_base) else {
        return Err(YoutubeError::NoTrack {
            lang: want_base,
            manual: meta.manual_langs.join(", "),
            auto: meta.auto_langs.join(", "),
        });
    };

    // An automatic track in a language the video is not spoken in is a
    // translation of ASR, not ASR. YouTube offers ~100 of these per video and
    // exposes them identically, so the spoken language is the only signal.
    // When YouTube reports no language at all we cannot tell them apart, so we
    // treat the track as ASR and let `allow_auto` carry the risk — refusing
    // outright would reject legitimate videos with absent metadata.
    if let Some(spoken) = meta.language.as_deref() {
        if base_lang(spoken) != want_base {
            return Err(YoutubeError::TranslatedRefused {
                lang: want_base,
                from: Some(spoken.to_string()),
            });
        }
    }

    if !allow_auto {
        return Err(YoutubeError::AutoNotAllowed { lang: want_base });
    }
    Ok(TrackChoice {
        lang_tag: tag,
        trust: CaptionTrust::Auto,
    })
}

/// Best tag in `tags` whose base subtag is `want_base`: exact match first,
/// then the shortest (then lexicographically first, for determinism).
fn best_tag(tags: &[String], want_base: &str) -> Option<String> {
    let mut matches: Vec<&String> =
        tags.iter().filter(|t| base_lang(t) == want_base).collect();
    matches.sort_by_key(|t| (t.len(), (*t).clone()));
    matches
        .iter()
        .find(|t| t.as_str() == want_base)
        .or(matches.first())
        .map(|t| (*t).clone())
}

/// `ja-JP` → `ja`. Mirrors the daemon's own `normalize_lang`; duplicated
/// rather than shared because that one is private to `lib.rs`.
fn base_lang(tag: &str) -> String {
    tag.split(['-', '_'])
        .next()
        .unwrap_or(tag)
        .trim()
        .to_ascii_lowercase()
}

// ── Auto-caption rolling-window collapse ─────────────────────────────────

/// Parse the fields ingest needs out of a `yt-dlp -J` document.
pub fn parse_metadata(json: &str) -> Result<VideoMeta, YoutubeError> {
    let doc: serde_json::Value = serde_json::from_str(json)
        .map_err(|e| YoutubeError::Metadata(format!("invalid JSON: {e}")))?;

    let id = doc
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| YoutubeError::Metadata("no \"id\" field".into()))?
        .to_string();

    // `duration` is seconds and may be int, float, or absent (live streams).
    let duration_ms = doc
        .get("duration")
        .and_then(|v| v.as_f64())
        .filter(|s| s.is_finite() && *s > 0.0)
        .map(|s| (s * 1000.0).round() as i64);

    Ok(VideoMeta {
        id,
        title: doc
            .get("title")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        duration_ms,
        language: doc
            .get("language")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        manual_langs: track_langs(&doc, "subtitles"),
        auto_langs: track_langs(&doc, "automatic_captions"),
    })
}

/// Sorted language tags of a caption map, skipping non-text formats. YouTube
/// lists `live_chat` under `subtitles` on streams; it is not a caption track.
fn track_langs(doc: &serde_json::Value, key: &str) -> Vec<String> {
    let mut langs: Vec<String> = doc
        .get(key)
        .and_then(|v| v.as_object())
        .map(|map| map.keys().filter(|k| *k != "live_chat").cloned().collect())
        .unwrap_or_default();
    langs.sort();
    langs
}
