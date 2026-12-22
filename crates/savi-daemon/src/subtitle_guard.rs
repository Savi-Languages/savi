//! Preserve episode tracks when delayed trailers or another title arrive under
//! the same capture identity. Full-track updates must retain timing/text anchors.
use savi_core::subtitle::{parse_subtitles, SubtitleLine};
use std::{fs, io, path::Path};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Decision {
    Accept,
    Keep(&'static str),
}

fn key(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

// Keep the parser's time order, but count a repeated block only once.
fn distinct(mut lines: Vec<SubtitleLine>) -> Vec<SubtitleLine> {
    let mut seen = std::collections::HashSet::new();
    lines.retain(|l| seen.insert((l.start_ms, l.end_ms, key(&l.text))));
    lines
}

pub(crate) fn decide(existing: Option<&str>, incoming: &str) -> Decision {
    let Ok(next) = parse_subtitles(incoming) else {
        return Decision::Keep("invalid incoming track");
    };
    let next = distinct(next);
    if next.is_empty() {
        return Decision::Keep("empty incoming track");
    }
    let Some(old) = existing
        .and_then(|s| parse_subtitles(s).ok())
        .map(distinct)
        .filter(|v| !v.is_empty())
    else {
        return Decision::Accept;
    };
    // A uniform shift preserves even short or repeated dialogue. Compare
    // both boundaries so a damaged final cue cannot masquerade as an offset.
    let shift = next[0].start_ms - old[0].start_ms;
    if next.len() == old.len()
        && old.iter().zip(&next).all(|(a, b)| {
            key(&a.text) == key(&b.text)
                && b.start_ms - a.start_ms == shift
                && b.end_ms - a.end_ms == shift
        })
    {
        return Decision::Accept;
    }
    // A tiny bootstrap/trailer must not permanently lock out a later full
    // episode. This exception only expands both duration and cue evidence.
    let end = |v: &[SubtitleLine]| v.iter().map(|l| l.end_ms).max().unwrap_or(0);
    if old.len() < 50
        && end(&old) < 120_000
        && next.len() >= old.len() * 5
        && end(&next) >= 600_000
        && end(&next) >= end(&old) * 5
    {
        return Decision::Accept;
    }
    // Do not let an otherwise matching prefix, suffix or sparse subset
    // erase known cues. The tolerant parser may skip a broken final block.
    if next.len() < old.len() {
        let known: std::collections::HashSet<_> = old
            .iter()
            .map(|l| (l.start_ms, l.end_ms, key(&l.text)))
            .collect();
        if next
            .iter()
            .all(|l| known.contains(&(l.start_ms, l.end_ms, key(&l.text))))
        {
            return Decision::Keep("incoming track is a partial fetch");
        }
    }
    // Compare spans, not absolute end times: a legitimate negative offset
    // can move an entire episode earlier without losing coverage.
    let span = |v: &[SubtitleLine]| i128::from(end(v) - v[0].start_ms);
    if next.len() * 5 < old.len() * 4 || (span(&next) + 2_000) * 5 < span(&old) * 4 {
        return Decision::Keep("incoming track loses episode coverage");
    }
    // Exact supersets preserve every known cue, including very short dialogue
    // in an incremental first fetch (e.g. a one-cue "uno" track).
    let next_cues: std::collections::HashSet<_> = next
        .iter()
        .map(|l| (l.start_ms, l.end_ms, key(&l.text)))
        .collect();
    if old
        .iter()
        .all(|l| next_cues.contains(&(l.start_ms, l.end_ms, key(&l.text))))
    {
        return Decision::Accept;
    }
    // A unique phrase must be unique on BOTH sides. Repeated phrases
    // must not move the median offset or multiply evidence for a match.
    let unique = |lines: &[SubtitleLine]| {
        let mut positions = std::collections::HashMap::new();
        for (i, line) in lines.iter().enumerate() {
            positions
                .entry(key(&line.text))
                .and_modify(|position| *position = None)
                .or_insert(Some(i));
        }
        positions
    };
    let before = unique(&old);
    let after = unique(&next);
    let mut offsets = Vec::new();
    let mut eligible = 0;
    for (text, position) in before {
        let Some(i) = position else { continue };
        if text.chars().count() < 4 && old.len() > 3 {
            continue;
        }
        eligible += 1;
        if let Some(&Some(j)) = after.get(&text) {
            offsets.push((i, next[j].start_ms - old[i].start_ms));
        }
    }
    offsets.sort_unstable_by_key(|&(_, delta)| delta);
    let Some(&(_, center)) = offsets.get(offsets.len() / 2) else {
        return Decision::Keep("incoming track has no matching episode anchors");
    };
    let mut thirds = [false; 3];
    let mut matched = 0;
    for (i, delta) in offsets {
        if delta.abs_diff(center) <= 2_000 {
            matched += 1;
            thirds[3 * i / old.len()] = true;
        }
    }
    // Two aligned cues can support one correction in a three-cue track.
    // For longer tracks require evidence across the episode, so shared
    // opening and closing credits cannot stand in for missing dialogue.
    if matched < 2
        || matched * 3 < eligible * 2
        || (old.len() >= 6 && !thirds.iter().all(|present| *present))
    {
        return Decision::Keep("incoming track lacks distributed episode anchors");
    }
    Decision::Accept
}

/// Prefer the track named by the episode record, including across format changes.
/// Hover-only tracks may have no record yet; choose the richest valid candidate.
pub(crate) fn read_track(dir: &Path) -> io::Result<Option<(String, String)>> {
    let selected = match fs::read(dir.join("subtitles.current.json")) {
        Ok(bytes) => serde_json::from_slice::<serde_json::Value>(&bytes)
            .ok()
            .and_then(|v| v.get("format").and_then(|f| f.as_str()).map(str::to_owned)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    let preferred = selected.or(match fs::read(dir.join("episode.json")) {
        Ok(bytes) => serde_json::from_slice::<serde_json::Value>(&bytes)
            .ok()
            .and_then(|v| {
                v.get("subtitlesFormat")
                    .and_then(|f| f.as_str())
                    .map(str::to_owned)
            }),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    });
    let mut candidates = Vec::new();
    for format in ["srt", "vtt", "ass"] {
        match fs::read_to_string(dir.join(format!("subtitles.{format}"))) {
            Ok(content) => {
                let count = parse_subtitles(&content).map(|v| v.len()).unwrap_or(0);
                if count > 0 && preferred.as_deref() == Some(format) {
                    return Ok(Some((content, format.into())));
                }
                candidates.push((count, content, format.to_string()));
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e),
        }
    }
    Ok(candidates
        .into_iter()
        .max_by_key(|c| c.0)
        .map(|(_, text, format)| (text, format)))
}

/// Caller holds the per-episode store lock. Back up accepted replacements and
/// atomically replace only the track; rejecting a trailer never fails audio finish.
pub(crate) fn write_track(dir: &Path, content: &str, format: &str) -> io::Result<(bool, String)> {
    if !matches!(format, "srt" | "vtt" | "ass") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "unsupported subtitle format",
        ));
    }
    let old = read_track(dir)?;
    if let Decision::Keep(reason) = decide(old.as_ref().map(|v| v.0.as_str()), content) {
        if let Some((_, old_format)) = old {
            preserve_rejected(dir, content, format);
            record_rejection(dir, reason);
            return Ok((false, old_format));
        }
        return Err(io::Error::new(io::ErrorKind::InvalidData, reason));
    }
    fs::create_dir_all(dir)?;
    if let Some((previous, previous_format)) = &old {
        if previous == content && previous_format == format {
            return Ok((true, format.into()));
        }
        preserve_alternate(dir, previous, previous_format, "previous")?;
        atomic_write(
            &dir.join("subtitles.previous.json"),
            &serde_json::to_vec(&serde_json::json!({
                "content":previous,"format":previous_format
            }))?,
        )?;
    }
    atomic_write(&dir.join(format!("subtitles.{format}")), content.as_bytes())?;
    atomic_write(
        &dir.join("subtitles.current.json"),
        &serde_json::to_vec(&serde_json::json!({"format":format}))?,
    )?;
    Ok((true, format.into()))
}

fn atomic_write(path: &Path, content: &[u8]) -> io::Result<()> {
    let pending = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&pending, content)?;
    if let Err(e) = fs::rename(&pending, path) {
        let _ = fs::remove_file(pending);
        return Err(e);
    }
    Ok(())
}
pub(crate) fn preserve_rejected(dir: &Path, content: &str, format: &str) {
    if let Err(error) = preserve_alternate(dir, content, format, "rejected") {
        eprintln!("[subtitle_guard] could not preserve rejected alternate; retaining current track: {error}");
    }
}

fn preserve_alternate(dir: &Path, content: &str, format: &str, kind: &str) -> io::Result<()> {
    let history = dir.join("subtitle-history");
    fs::create_dir_all(&history)?;
    // Duplicate retries must not evict a distinct recoverable alternate.
    for entry in fs::read_dir(&history)?.filter_map(Result::ok) {
        let path = entry.path();
        if !path
            .file_name()
            .is_some_and(|n| n.to_string_lossy().ends_with(&format!("-{kind}.json")))
        {
            continue;
        }
        if let Ok(bytes) = fs::read(path) {
            if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                if value["content"].as_str() == Some(content)
                    && value["format"].as_str() == Some(format)
                {
                    return Ok(());
                }
            }
        }
    }
    let file = history.join(format!(
        "{}-{}-{kind}.json",
        crate::episode_store::now_ms(),
        uuid::Uuid::new_v4()
    ));
    atomic_write(
        &file,
        &serde_json::to_vec(&serde_json::json!({"content":content,"format":format,"kind":kind}))?,
    )?;
    // Bound each category independently: repeated rejected trailers must not
    // evict a previous good track.
    let mut entries: Vec<_> = fs::read_dir(&history)?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .is_some_and(|n| n.to_string_lossy().ends_with(&format!("-{kind}.json")))
        })
        .collect();
    entries.sort();
    let excess = entries.len().saturating_sub(3);
    for path in entries.into_iter().take(excess) {
        fs::remove_file(path)?;
    }
    Ok(())
}

pub(crate) fn record_rejection(dir: &Path, reason: &'static str) {
    if let (Some(library), Some(id)) = (
        dir.parent().and_then(Path::parent),
        dir.file_name().and_then(|s| s.to_str()),
    ) {
        let mut trace = crate::capture_diagnostics::Attempt::new(
            library,
            id,
            "subtitle_guard",
            "subtitle_update",
        );
        trace.finish(
            &Ok::<(), &str>(()),
            serde_json::json!({"accepted":false,"reason":reason}),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn track(words: &[&str]) -> String {
        words
            .iter()
            .enumerate()
            .map(|(i, w)| {
                format!(
                    "{}\n00:{:02}:00,000 --> 00:{:02}:02,000\n{w}\n\n",
                    i + 1,
                    i,
                    i
                )
            })
            .collect()
    }
    #[test]
    fn shared_credits_cannot_replace_the_episode() {
        let words: Vec<_> = (0..12).map(|n| format!("dialogue {n}")).collect();
        let original: Vec<_> = words.iter().map(String::as_str).collect();
        let old = track(&original);
        for changed in [4..12, 0..8, 4..8] {
            let mut other = original.clone();
            other[changed].fill("unrelated dialogue");
            assert!(matches!(
                decide(Some(&old), &track(&other)),
                Decision::Keep(_)
            ));
        }
    }

    #[test]
    fn incomplete_or_duplicate_padded_tracks_cannot_erase_dialogue() {
        let words: Vec<_> = (0..12).map(|n| format!("dialogue {n}")).collect();
        let old = track(&words.iter().map(String::as_str).collect::<Vec<_>>());
        let blocks: Vec<_> = old.trim_end().split("\n\n").collect();
        let padded = [blocks[..4].to_vec(), vec![blocks[11]; 8]].concat();
        for partial in [
            padded.join("\n\n"),
            blocks[..11].join("\n\n"),
            old.replace("00:11:00,000 -->", "00:11:00,000 ->"),
            old.replace("00:11:00,000", "9223372036854775807:00:00,000"),
        ] {
            assert!(matches!(decide(Some(&old), &partial), Decision::Keep(_)));
        }
        let reordered = blocks.into_iter().rev().collect::<Vec<_>>().join("\n\n");
        assert_eq!(decide(Some(&old), &reordered), Decision::Accept);
    }

    #[test]
    fn short_corrections_and_uniform_offsets_preserve_identity() {
        let old = track(&["alpha dialogue", "beta typo", "gamma dialogue"]);
        let corrected = old.replace("beta typo", "beta dialogue");
        assert_eq!(decide(Some(&old), &corrected), Decision::Accept);
        let short = track(&["はい", "いいえ"]);
        let shifted = short
            .replace(":00,000", ":05,000")
            .replace(":02,000", ":07,000");
        assert_eq!(decide(Some(&short), &shifted), Decision::Accept);
        assert_eq!(decide(Some(&shifted), &short), Decision::Accept);
        assert!(matches!(
            decide(Some(&short), &track(&["白", "黒"])),
            Decision::Keep(_)
        ));
    }

    #[test]
    fn unrelated_full_length_track_is_rejected() {
        assert!(matches!(
            decide(
                Some(&track(&[
                    "alpha dialogue",
                    "beta dialogue",
                    "gamma dialogue"
                ])),
                &track(&["other alpha", "other beta", "other gamma"])
            ),
            Decision::Keep(_)
        ));
    }
    #[test]
    fn matching_partial_fetch_cannot_erase_tail() {
        assert!(matches!(
            decide(
                Some(&track(&[
                    "alpha dialogue",
                    "beta dialogue",
                    "gamma dialogue"
                ])),
                &track(&["alpha dialogue"])
            ),
            Decision::Keep(_)
        ));
    }
    #[test]
    fn genuine_extended_track_and_idempotent_retry_are_accepted() {
        let old = track(&["alpha dialogue", "beta dialogue", "gamma dialogue"]);
        assert_eq!(decide(Some(&old), &old), Decision::Accept);
        assert_eq!(
            decide(
                Some(&old),
                &track(&[
                    "alpha dialogue",
                    "beta dialogue",
                    "gamma dialogue",
                    "delta dialogue"
                ])
            ),
            Decision::Accept
        );
    }
    #[test]
    fn a_trailer_first_does_not_block_the_full_episode() {
        let full: Vec<String> = (0..20)
            .map(|n| format!("actual episode dialogue {n}"))
            .collect();
        let words: Vec<&str> = full.iter().map(String::as_str).collect();
        assert_eq!(
            decide(Some(&track(&["unrelated trailer"])), &track(&words)),
            Decision::Accept
        );
    }
    #[test]
    fn a_consistent_user_offset_is_allowed() {
        let old = track(&["alpha dialogue", "beta dialogue", "gamma dialogue"]);
        let shifted = old
            .replace(":00,000", ":05,000")
            .replace(":02,000", ":07,000");
        assert_eq!(decide(Some(&old), &shifted), Decision::Accept);
    }
    #[test]
    fn accepted_cross_format_track_is_selected_without_an_episode_record() {
        let tmp = tempfile::tempdir().unwrap();
        let old = track(&["alpha dialogue", "beta dialogue", "gamma dialogue"]);
        write_track(tmp.path(), &old, "srt").unwrap();
        let new = old.replace(",000", ".000");
        write_track(tmp.path(), &new, "vtt").unwrap();
        assert_eq!(
            read_track(tmp.path()).unwrap().unwrap(),
            (new, "vtt".into())
        );
    }
    #[test]
    fn incremental_short_cues_are_preserved_in_a_superset() {
        assert_eq!(
            decide(Some(&track(&["uno"])), &track(&["uno", "dos"])),
            Decision::Accept
        );
    }
    #[test]
    fn malformed_or_empty_fetch_does_not_erase_track() {
        assert!(matches!(
            decide(Some(&track(&["alpha dialogue"])), "WEBVTT\n"),
            Decision::Keep(_)
        ));
        assert!(matches!(decide(None, "not subtitles"), Decision::Keep(_)));
    }
    #[test]
    fn first_valid_track_can_replace_unparseable_legacy_file() {
        assert_eq!(
            decide(Some("broken"), &track(&["alpha dialogue"])),
            Decision::Accept
        );
    }
    #[test]
    fn history_failure_does_not_fail_rejection_or_erase_current_track() {
        let tmp = tempfile::tempdir().unwrap();
        let old = track(&["alpha dialogue", "beta dialogue", "gamma dialogue"]);
        write_track(tmp.path(), &old, "srt").unwrap();
        fs::write(
            tmp.path().join("subtitle-history"),
            b"blocks history directory",
        )
        .unwrap();
        assert!(
            !write_track(tmp.path(), &track(&["wrong trailer"]), "srt")
                .unwrap()
                .0
        );
        assert_eq!(read_track(tmp.path()).unwrap().unwrap().0, old);
    }
    #[test]
    fn repeated_rejections_preserve_distinct_alternates() {
        let tmp = tempfile::tempdir().unwrap();
        for text in ["first", "second", "second", "second", "second"] {
            preserve_alternate(tmp.path(), text, "srt", "rejected").unwrap();
        }
        assert_eq!(
            fs::read_dir(tmp.path().join("subtitle-history"))
                .unwrap()
                .count(),
            2
        );
    }
    #[test]
    fn hover_track_is_protected_and_good_replacement_is_backed_up() {
        let tmp = tempfile::tempdir().unwrap();
        let old = track(&["alpha dialogue", "beta dialogue", "gamma dialogue"]);
        write_track(tmp.path(), &old, "srt").unwrap();
        assert!(
            !write_track(
                tmp.path(),
                &track(&["other alpha", "other beta", "other gamma"]),
                "vtt"
            )
            .unwrap()
            .0
        );
        assert_eq!(read_track(tmp.path()).unwrap().unwrap().0, old);
        write_track(
            tmp.path(),
            &track(&[
                "alpha dialogue",
                "beta dialogue",
                "gamma dialogue",
                "delta dialogue",
            ]),
            "srt",
        )
        .unwrap();
        let backup: serde_json::Value =
            serde_json::from_slice(&fs::read(tmp.path().join("subtitles.previous.json")).unwrap())
                .unwrap();
        assert_eq!(backup["content"], old);
    }
}
