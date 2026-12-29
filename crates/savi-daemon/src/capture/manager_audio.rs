use super::*;

impl CaptureManager {
    /// `Some(browser_hint)` when this session's audio SHOULD be recorded by the
    /// daemon's own tap — i.e. `capture/start` was called with `audio: true`.
    /// `None` for subtitles-only, legacy chunk-mode, and unknown sessions.
    ///
    /// This is what lets a route re-arm a recorder it has no memory of. The
    /// engine's own `dormant_hint` can only answer for a capture it already
    /// tracks, so after a daemon restart it says "nothing to re-arm" about a
    /// session that very much wants recording.
    pub fn audio_hint(&self, capture_id: &str) -> Option<Option<String>> {
        let sessions = self.sessions.lock().unwrap();
        let session = sessions.get(capture_id)?;
        (session.audio == Some(true)).then(|| session.browser.clone())
    }

    /// Check the generation before touching the session or accessing the tap.
    /// The caller holds the capture's lifecycle lock across this check and
    /// playback admission so a same-ID start cannot replace the generation.
    pub(crate) fn accepts_playback_generation(
        &self,
        capture_id: &str,
        generation: Option<&str>,
    ) -> bool {
        self.sessions
            .lock()
            .unwrap()
            .get(capture_id)
            .is_some_and(|session| {
                session.playback_generation.as_deref() == generation
            })
    }

    /// This session's resume counter, for [`segment_key`] /
    /// [`client_segment_id`]. `0` for an unknown session, which is also the
    /// identity transform — an unknown id is about to 404 anyway.
    pub fn segment_generation(&self, capture_id: &str) -> u32 {
        self.sessions
            .lock()
            .unwrap()
            .get(capture_id)
            .map_or(0, |s| s.segment_generation)
    }

    /// First chunk of a segment creates it (recording mediaTimeMs + rate);
    /// later chunks with the same segment_id append bytes. The manifest is
    /// rewritten after every chunk so a restart recovers the exact byte/rate
    /// state.
    #[cfg(test)]
    pub fn append_chunk(
        &self,
        capture_id: &str,
        segment_id: &str,
        media_time_ms: i64,
        rate: f32,
        bytes: &[u8],
    ) -> Result<u64, CaptureError> {
        self.append_chunk_from(
            capture_id,
            segment_id,
            media_time_ms,
            rate,
            bytes,
            CaptureWriter::Offline,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn append_chunk_from(
        &self,
        capture_id: &str,
        segment_id: &str,
        media_time_ms: i64,
        rate: f32,
        bytes: &[u8],
        writer: CaptureWriter<'_>,
    ) -> Result<u64, CaptureError> {
        let lifecycle = lifecycle_lock(capture_id);
        let _guard = lifecycle.lock().unwrap();
        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions
            .get_mut(capture_id)
            .ok_or(CaptureError::UnknownSession)?;

        if session.audio.is_some() || session.playback_generation.is_some() {
            return Err(CaptureError::ChunkModeRequired);
        }
        authorize_writer(session, writer)?;

        // Namespaced like `begin_local_segment`: a resumed session's `s0` must
        // not append into the previous run's file.
        let key = segment_key(session.segment_generation, segment_id);
        let existing =
            session.segments.iter_mut().find(|s| s.segment_id == key);
        let path = match existing {
            Some(meta) => {
                if meta.path.extension().and_then(|ext| ext.to_str())
                    != Some("webm")
                {
                    return Err(CaptureError::ChunkModeRequired);
                }
                meta.bytes += bytes.len() as u64;
                meta.path.clone()
            }
            None => {
                let path = session.dir.join(format!("{key}.webm"));
                session.segments.push(SegmentMeta {
                    segment_id: key.clone(),
                    media_time_ms,
                    rate,
                    path: path.clone(),
                    bytes: bytes.len() as u64,
                });
                path
            }
        };
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)?;
        file.write_all(bytes)?;
        write_manifest(session)?;
        self.stamp(capture_id);
        Ok(bytes.len() as u64)
    }

    /// The engine admits the sequence before calling this. Stage every
    /// new entry under one session lock, then publish a single manifest.
    /// On failure discard the staged suffix. Empty placeholders are safe
    /// to reuse; never unlink a file that might contain banked audio.
    pub fn prepare_playback(
        &self,
        capture_id: &str,
        ops: &[crate::capture_audio::WireSegmentOp],
    ) -> Result<Vec<crate::capture_audio::EngineOp>, CaptureError> {
        use crate::capture_audio::{EngineOp, WireSegmentOp};

        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions
            .get_mut(capture_id)
            .ok_or(CaptureError::UnknownSession)?;
        let original = session.segments.len();
        let result = (|| {
            let mut commands = Vec::with_capacity(ops.len());
            for op in ops {
                match op {
                    WireSegmentOp::Start { segment } => {
                        let (key, path) = Self::register_segment(
                            session,
                            &segment.segment_id,
                            segment.media_time_ms,
                            segment.rate,
                        )?;
                        if crate::verbose_logging() {
                            eprintln!(
                                "savi: capture {capture_id} opening segment \
                                 {key} at {}ms",
                                segment.media_time_ms
                            );
                        }
                        commands.push(EngineOp::Begin {
                            segment_id: key,
                            path,
                        });
                    }
                    WireSegmentOp::End => commands.push(EngineOp::End),
                }
            }
            if session.segments.len() != original {
                write_manifest(session)?;
            }
            Ok(commands)
        })();
        if result.is_err() {
            session.segments.truncate(original);
        }
        result
    }

    #[cfg(test)]
    pub(super) fn begin_local_segment(
        &self,
        capture_id: &str,
        segment_id: &str,
        media_time_ms: i64,
        rate: f32,
    ) -> Result<(String, PathBuf), CaptureError> {
        use crate::capture_audio::{EngineOp, WireSegmentMeta, WireSegmentOp};
        let segment = WireSegmentMeta {
            segment_id: segment_id.into(),
            media_time_ms,
            rate,
        };
        let mut ops = self.prepare_playback(
            capture_id,
            &[WireSegmentOp::Start { segment }],
        )?;
        match ops.pop() {
            Some(EngineOp::Begin { segment_id, path }) => {
                Ok((segment_id, path))
            }
            _ => unreachable!("one start yields one begin"),
        }
    }

    /// Register a daemon-recorded segment (SV-18): the counterpart of
    /// `append_chunk`'s first-chunk branch for segments whose audio the
    /// daemon's own tap writes (wav, via the capture-audio engine) instead of
    /// arriving as extension-recorded webm chunks. Returns the segment's file
    /// path; idempotent on `segment_id`. Wav and webm segments coexist in one
    /// session — the manifest stores bare filenames and the stitcher measures
    /// files with ffmpeg, format-agnostically.
    /// `segment_id` is the CLIENT's id; the returned key is what the manifest
    /// and the engine use. Namespacing happens HERE rather than at the call
    /// site, so a caller cannot forget it and silently reopen the previous
    /// run's segment.
    fn register_segment(
        session: &mut CaptureSession,
        segment_id: &str,
        media_time_ms: i64,
        rate: f32,
    ) -> Result<(String, PathBuf), CaptureError> {
        let key = segment_key(session.segment_generation, segment_id);
        if let Some(meta) =
            session.segments.iter().find(|s| s.segment_id == key)
        {
            return Ok((key, meta.path.clone()));
        }
        let path = session.dir.join(format!("{key}.wav"));
        // Publish a real path even if the tap has not delivered samples yet.
        // The recorder initializes this empty file on its first audio chunk.
        // Both registration and the recorder preserve any audio already there.
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(_) => {}
            Err(e)
                if e.kind() == std::io::ErrorKind::AlreadyExists
                    && path.is_file() => {}
            Err(e) => return Err(CaptureError::Io(e)),
        }
        session.segments.push(SegmentMeta {
            segment_id: key.clone(),
            media_time_ms,
            rate,
            path: path.clone(),
            bytes: 0,
        });
        Ok((key, path))
    }

    /// The id the CLIENT knows a manifest key by, for this session.
    pub fn client_segment_id(&self, capture_id: &str, key: &str) -> String {
        client_segment_id(self.segment_generation(capture_id), key)
    }

    /// Record the final size of a daemon-recorded segment once its wav file
    /// closes. Unknown capture/segment ids are NOT errors — the session may
    /// have finished (and been taken) before the engine's close raced in.
    pub fn finish_local_segment(
        &self,
        capture_id: &str,
        segment_id: &str,
        bytes: u64,
    ) -> Result<(), CaptureError> {
        let mut sessions = self.sessions.lock().unwrap();
        let Some(session) = sessions.get_mut(capture_id) else {
            return Ok(());
        };
        let Some(meta) = session
            .segments
            .iter_mut()
            .find(|s| s.segment_id == segment_id)
        else {
            return Ok(());
        };
        meta.bytes = bytes;
        write_manifest(session)?;
        self.stamp(capture_id);
        Ok(())
    }

    pub fn set_subtitles(
        &self,
        capture_id: &str,
        content: String,
        format: String,
    ) -> Result<(), CaptureError> {
        self.set_subtitles_from(
            capture_id,
            None,
            content,
            format,
            CaptureWriter::Offline,
        )
    }

    pub(crate) fn set_subtitles_from(
        &self,
        capture_id: &str,
        generation: Option<&str>,
        content: String,
        format: String,
        writer: CaptureWriter<'_>,
    ) -> Result<(), CaptureError> {
        let lifecycle = lifecycle_lock(capture_id);
        let _guard = lifecycle.lock().unwrap();
        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions
            .get_mut(capture_id)
            .ok_or(CaptureError::UnknownSession)?;
        if session.playback_generation.as_deref() != generation {
            return Err(CaptureError::StaleGeneration);
        }
        authorize_writer(session, writer)?;
        session.subtitles = Some((content, format));
        write_manifest(session)?;
        self.stamp(capture_id);
        Ok(())
    }

    pub(crate) fn authorize_playback_writer(
        &self,
        capture_id: &str,
        writer: CaptureWriter<'_>,
    ) -> Result<(), CaptureError> {
        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions
            .get_mut(capture_id)
            .ok_or(CaptureError::UnknownSession)?;
        authorize_writer(session, writer)
    }
}
