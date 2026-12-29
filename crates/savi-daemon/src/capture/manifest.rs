use super::*;

/// One segment as stored in `manifest.json`. The audio bytes live in `file`
/// (a bare filename, relative to the working dir — the dir can be relocated
/// without rewriting the manifest); the absolute path is reconstructed on
/// load.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ManifestSegment {
    pub(super) segment_id: String,
    pub(super) media_time_ms: i64,
    pub(super) rate: f32,
    pub(super) bytes: u64,
    pub(super) file: String,
}

/// `(content, format)` subtitles, as stored in the manifest.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestSubtitles {
    content: String,
    format: String,
}

/// The complete on-disk session state. Written on start, on every
/// `append_chunk`, and on `set_subtitles`, so a daemon restart can rebuild
/// the in-memory session from disk (the `.webm` bytes were never lost — only
/// this segment→media-time/rate map was, before v2).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Manifest {
    #[serde(default)]
    pub(super) sync_owner: Option<String>,
    pub(super) episode_id: String,
    pub(super) capture_id: String,
    pub(super) show: Option<String>,
    #[serde(default)]
    pub(super) show_id: Option<String>,
    pub(super) title: Option<String>,
    pub(super) lang: Option<String>,
    subtitles: Option<ManifestSubtitles>,
    pub(super) segments: Vec<ManifestSegment>,
    /// Audio intent + browser hint from `capture/start` — see
    /// [`CaptureSession::audio`]. `#[serde(default)]` so a manifest written by
    /// an older daemon still loads (as legacy/no-hint).
    #[serde(default)]
    pub(super) audio: Option<bool>,
    #[serde(default)]
    pub(super) browser: Option<String>,
    /// Resume counter — see [`CaptureSession::segment_generation`]. Defaults to
    /// 0 so a manifest written before generations existed keeps its verbatim
    /// segment ids.
    #[serde(default)]
    pub(super) segment_generation: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) playback_generation: Option<String>,
}

impl Manifest {
    pub(super) fn subtitle_content(&self) -> Option<&str> {
        self.subtitles.as_ref().map(|s| s.content.as_str())
    }

    pub(super) const FILE: &'static str = "manifest.json";

    /// Snapshot a live session into its serializable manifest form.
    fn from_session(session: &CaptureSession) -> Self {
        Manifest {
            sync_owner: session.sync_owner.clone(),
            episode_id: session.episode_id.clone(),
            capture_id: session.capture_id.clone(),
            show: session.show.clone(),
            show_id: session.show_id.clone(),
            title: session.title.clone(),
            lang: session.lang.clone(),
            audio: session.audio,
            browser: session.browser.clone(),
            segment_generation: session.segment_generation,
            playback_generation: session.playback_generation.clone(),
            subtitles: session.subtitles.as_ref().map(|(content, format)| {
                ManifestSubtitles {
                    content: content.clone(),
                    format: format.clone(),
                }
            }),
            segments: session
                .segments
                .iter()
                .map(|s| ManifestSegment {
                    segment_id: s.segment_id.clone(),
                    media_time_ms: s.media_time_ms,
                    rate: s.rate,
                    bytes: s.bytes,
                    // File name only — the dir is implied by where the
                    // manifest lives, so the working dir stays relocatable.
                    file: s
                        .path
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_else(|| format!("{}.webm", s.segment_id)),
                })
                .collect(),
        }
    }

    /// Rebuild a live session from a manifest found under `dir`, restoring
    /// absolute segment paths (`dir.join(file)`).
    pub(super) fn into_session(self, dir: PathBuf) -> CaptureSession {
        let segments = self
            .segments
            .into_iter()
            .map(|s| SegmentMeta {
                path: dir.join(&s.file),
                segment_id: s.segment_id,
                media_time_ms: s.media_time_ms,
                rate: s.rate,
                bytes: s.bytes,
            })
            .collect();
        CaptureSession {
            capture_id: self.capture_id,
            sync_owner: self.sync_owner,
            episode_id: self.episode_id,
            show: self.show,
            show_id: self.show_id,
            title: self.title,
            lang: self.lang,
            dir,
            segments,
            subtitles: self.subtitles.map(|s| (s.content, s.format)),
            audio: self.audio,
            browser: self.browser,
            segment_generation: self.segment_generation,
            playback_generation: self.playback_generation,
        }
    }
}

/// Persist a session's manifest atomically (write to a temp sibling, then
/// rename) so a concurrent reader/crash never sees a half-written file. The
/// manager holds its `Mutex` across this call, so writers don't race each
/// other; the temp+rename guards readers (and `reload` on a fresh process).
pub(super) fn write_manifest(
    session: &CaptureSession,
) -> Result<(), CaptureError> {
    let manifest = Manifest::from_session(session);
    let json = serde_json::to_string_pretty(&manifest)?;
    let final_path = session.dir.join(Manifest::FILE);
    let tmp_path = session.dir.join(format!("{}.tmp", Manifest::FILE));
    std::fs::write(&tmp_path, json)?;
    std::fs::rename(&tmp_path, &final_path)?;
    Ok(())
}

pub(super) fn authorize_writer(
    session: &mut CaptureSession,
    writer: CaptureWriter<'_>,
) -> Result<(), CaptureError> {
    let Some(owner) = session.sync_owner.as_deref() else {
        return Ok(());
    };
    match writer {
        CaptureWriter::Verified(actual) if actual == owner => Ok(()),
        CaptureWriter::Verified(_) | CaptureWriter::Mismatched => {
            Err(CaptureError::WriterChanged)
        }
        CaptureWriter::Offline => {
            // Persist the loss of provenance before accepting any local data.
            let previous = session.sync_owner.take();
            if let Err(error) = write_manifest(session) {
                session.sync_owner = previous;
                return Err(error);
            }
            Ok(())
        }
    }
}
