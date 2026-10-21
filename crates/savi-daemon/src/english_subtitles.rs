//! Optional, source-bound companion subtitles. Embedded in the existing sidecar
//! so old uploaders preserve them before reclaiming local episode files.
use crate::{
    capture::{safe, CaptureError},
    condense::parse_subtitles,
};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cue {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    pub content: String,
    pub format: String,
    pub language: String,
    pub provider: String,
    pub source_id: String,
    pub track_id: String,
    #[serde(default)]
    pub source_offset_ms: i64,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnglishSubtitles {
    pub version: u8,
    pub language: String,
    pub provider: String,
    pub source_id: String,
    pub track_id: String,
    #[serde(default)]
    pub source_offset_ms: i64,
    /// Exact primary source cues, before audio condensation. This binds the
    /// companion to the accepted edition/offset and supports full-text reading.
    pub source_cues: Vec<Cue>,
    pub cues: Vec<Cue>,
}
fn cues(raw: &str) -> Result<Vec<Cue>, CaptureError> {
    if raw.len() > 1_000_000 {
        return Err(invalid());
    }
    let lines = parse_subtitles(raw)?
        .into_iter()
        .map(|l| Cue {
            start_ms: l.start_ms,
            end_ms: l.end_ms,
            text: l.text,
        })
        .collect::<Vec<_>>();
    if !valid_cues(&lines) {
        return Err(invalid());
    }
    Ok(lines)
}
fn invalid() -> CaptureError {
    std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        "invalid English subtitle companion",
    )
    .into()
}
fn valid_cues(lines: &[Cue]) -> bool {
    !lines.is_empty()
        && lines.len() <= 20_000
        && lines.windows(2).all(|w| w[0].start_ms <= w[1].start_ms)
        && lines.iter().all(|l| {
            l.start_ms >= 0
                && l.end_ms > l.start_ms
                && l.end_ms <= 604800000
                && !l.text.trim().is_empty()
                && l.text.len() <= 10000
        })
}
impl EnglishSubtitles {
    pub fn from_input(capture_id: &str, primary: &str, input: Input) -> Result<Self, CaptureError> {
        if !matches!(input.format.as_str(), "srt" | "vtt") {
            return Err(invalid());
        }
        let value = Self {
            version: 1,
            language: input.language,
            provider: input.provider,
            source_id: input.source_id,
            track_id: input.track_id,
            source_offset_ms: input.source_offset_ms,
            source_cues: cues(primary)?,
            cues: cues(&input.content)?,
        };
        if !value.valid(capture_id) {
            return Err(invalid());
        }
        Ok(value)
    }
    pub fn valid(&self, capture_id: &str) -> bool {
        self.version == 1
            && (-86400000..=86400000).contains(&self.source_offset_ms)
            && (self.language == "en" || self.language.starts_with("en-"))
            && matches!(self.provider.as_str(), "netflix" | "youtube")
            && self.source_id.starts_with(&format!("{}:", self.provider))
            && safe(&self.source_id) == capture_id
            && !self.track_id.is_empty()
            && self.track_id.len() <= 256
            && !self.track_id.contains("://")
            && valid_cues(&self.cues)
            && valid_cues(&self.source_cues)
    }
    pub fn matches(&self, capture_id: &str, primary: &str) -> bool {
        self.valid(capture_id) && cues(primary).is_ok_and(|c| c == self.source_cues)
    }
}
/// Preserve a richer matching companion if an optional platform fetch is partial.
pub fn save_guarded(
    dir: &Path,
    capture_id: &str,
    primary: &str,
    value: &EnglishSubtitles,
) -> Result<bool, CaptureError> {
    if let Some(old) = load(dir, capture_id, primary) {
        let end = |v: &[Cue]| v.iter().map(|c| c.end_ms).max().unwrap_or(0);
        if value.cues.len() * 5 < old.cues.len() * 4
            || end(&value.cues) + 2000 < end(&old.cues) * 4 / 5
        {
            return Ok(false);
        }
    }
    save(dir, value)?;
    Ok(true)
}
/// Caller holds the episode store lock. Atomic write also survives daemon restart.
pub fn save(dir: &Path, value: &EnglishSubtitles) -> Result<(), CaptureError> {
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!(".english-{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, serde_json::to_vec(value)?)?;
    std::fs::rename(tmp, dir.join("english-subtitles.json"))?;
    Ok(())
}
pub fn load(dir: &Path, capture_id: &str, primary: &str) -> Option<EnglishSubtitles> {
    let raw = std::fs::read(dir.join("english-subtitles.json")).ok()?;
    if raw.len() > 4_000_000 {
        return None;
    }
    let value: EnglishSubtitles = serde_json::from_slice(&raw).ok()?;
    value.matches(capture_id, primary).then_some(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    const JA: &str = "1\n00:00:01,000 --> 00:00:03,000\n帰ろう。\n";
    fn input() -> Input {
        Input {
            content: "1\n00:00:00,900 --> 00:00:03,200\nLet's go home.\n".into(),
            format: "srt".into(),
            language: "en".into(),
            provider: "netflix".into(),
            source_id: "netflix:123".into(),
            track_id: "english-main".into(),
            source_offset_ms: 0,
        }
    }
    #[test]
    fn companion_is_bound_to_source_and_survives_reload() {
        let dir = tempfile::tempdir().unwrap();
        let value = EnglishSubtitles::from_input("netflix_123", JA, input()).unwrap();
        save(dir.path(), &value).unwrap();
        assert_eq!(load(dir.path(), "netflix_123", JA), Some(value));
        assert!(load(dir.path(), "netflix_456", JA).is_none());
        assert!(load(dir.path(), "netflix_123", &JA.replace("帰ろう。", "別の版")).is_none());
        assert!(load(dir.path(), "netflix_123", &JA.replace("01,000", "02,000")).is_none());
    }
    #[test]
    fn rejects_unverified_language_source_or_invalid_track() {
        let mut v = input();
        v.language = "en_from_ja".into();
        assert!(EnglishSubtitles::from_input("netflix_123", JA, v).is_err());
        let mut v = input();
        v.source_id = "netflix:456".into();
        assert!(EnglishSubtitles::from_input("netflix_123", JA, v).is_err());
        let mut v = input();
        v.source_offset_ms = i64::MIN;
        assert!(EnglishSubtitles::from_input("netflix_123", JA, v).is_err());
        let mut v = input();
        v.content = "no cues".into();
        assert!(EnglishSubtitles::from_input("netflix_123", JA, v).is_err());
    }
}
