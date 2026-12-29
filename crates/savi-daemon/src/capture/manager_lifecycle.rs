use super::*;

impl CaptureManager {
    /// Scan `<root>/.capture/*/manifest.json` and load each into the
    /// in-memory session map, rebuilding `SegmentMeta` from the manifest (the
    /// `.webm` files are already on disk). Idempotent — re-keys by captureId,
    /// so calling it twice just overwrites with the same data. A working dir
    /// without a readable/parseable manifest is skipped, not fatal.
    ///
    /// A manifest matching a [`FINISH_FAILED_MARKER`] is skipped: its session
    /// already ran to a finish that FAILED, and reloading it would retry that
    /// same doomed finish 90 idle minutes after every daemon start, forever —
    /// one dead placeholder session produced six identical silent takes and six
    /// "couldn't save this episode" dialogs over four days that way. The files
    /// stay on disk, and a re-watch resumes them (`start` clears the marker).
    pub fn reload(&self) -> Result<(), CaptureError> {
        let entries = match std::fs::read_dir(&self.root) {
            Ok(e) => e,
            // No `.capture` dir yet → nothing to recover.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.into()),
        };
        let mut sessions = self.sessions.lock().unwrap();
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let manifest_path = dir.join(Manifest::FILE);
            let raw = match std::fs::read_to_string(&manifest_path) {
                Ok(raw) => raw,
                Err(_) => continue, // no manifest in this dir — skip
            };
            match serde_json::from_str::<Manifest>(&raw) {
                Ok(manifest) => {
                    if manifest_finish_failed(&dir, manifest.segment_generation)
                    {
                        continue;
                    }
                    let session = manifest.into_session(dir);
                    // Fresh activity stamp: a recovered session gets a full
                    // idle window before the orphan sweeper may reap it.
                    self.stamp(&session.capture_id);
                    sessions.insert(session.capture_id.clone(), session);
                }
                Err(e) => eprintln!(
                    "savi: ignoring corrupt manifest {}: {e}",
                    manifest_path.display()
                ),
            }
        }
        Ok(())
    }

    /// Start (or **resume**) a capture for `episode_id`. The capture id is
    /// `safe(episode_id)` — deterministic, so the same episode always maps to
    /// the same working dir. If a session for that id is already in memory OR
    /// a `manifest.json` exists on disk, it is RESUMED (loaded, kept for
    /// appending) instead of recreated; new segments append (fresh
    /// segmentIds) and overlaps resolve via first-listen-wins at finish.
    /// Returns the (stable) capture id.
    #[cfg(test)]
    pub fn start(
        &self,
        episode_id: String,
        show: Option<String>,
        show_id: Option<String>,
        title: Option<String>,
        lang: Option<String>,
        audio: Option<bool>,
        browser: Option<String>,
    ) -> Result<String, CaptureError> {
        self.start_scoped(
            episode_id, show, show_id, title, lang, audio, browser, None, None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn start_scoped(
        &self,
        episode_id: String,
        show: Option<String>,
        show_id: Option<String>,
        title: Option<String>,
        lang: Option<String>,
        audio: Option<bool>,
        browser: Option<String>,
        sync_owner: Option<String>,
        playback_generation: Option<String>,
    ) -> Result<String, CaptureError> {
        let capture_id = safe(&episode_id);
        self.stamp(&capture_id);
        let dir = self.root.join(&capture_id);

        // Guarantee the working dir exists up front, on EVERY path. A resumed
        // session (in memory or on disk) can outlive its directory if a prior
        // finish deleted it — then the next manifest/chunk write fails with
        // ENOENT ("No such file or directory"). create_dir_all is a no-op when
        // the dir is already present, so true resumes are unaffected.
        std::fs::create_dir_all(&dir)?;

        let mut sessions = self.sessions.lock().unwrap();

        // Already live in memory → resume as-is (keep its segments/subtitles),
        // but re-record the audio intent: the user may have toggled audio
        // recording between the two starts, and a stale intent would either
        // strand the tap or arm it against the user's setting.
        if let Some(session) = sessions.get_mut(&capture_id) {
            let previous_owner = session.sync_owner.clone();
            if session.sync_owner != sync_owner {
                session.sync_owner = None;
            }
            let previous_audio = std::mem::replace(&mut session.audio, audio);
            let previous_browser =
                std::mem::replace(&mut session.browser, browser);
            let previous_generation = std::mem::replace(
                &mut session.playback_generation,
                playback_generation,
            );
            // A new `start` means a new segmenter on the client, numbering from
            // s0 again. Bump the generation so those ids cannot land on the
            // previous run's segments.
            session.segment_generation += 1;
            if let Err(error) = write_manifest(session) {
                session.sync_owner = previous_owner;
                session.audio = previous_audio;
                session.browser = previous_browser;
                session.playback_generation = previous_generation;
                session.segment_generation -= 1;
                return Err(error);
            }
            let _ = std::fs::remove_file(dir.join(FINISH_FAILED_MARKER));
            return Ok(capture_id);
        }

        // On disk from a previous process → reload and resume.
        let manifest_path = dir.join(Manifest::FILE);
        if manifest_path.exists() {
            if let Ok(raw) = std::fs::read_to_string(&manifest_path) {
                if let Ok(manifest) = serde_json::from_str::<Manifest>(&raw) {
                    let mut session = manifest.into_session(dir);
                    if session.sync_owner != sync_owner {
                        session.sync_owner = None;
                    }
                    session.audio = audio;
                    session.browser = browser;
                    session.playback_generation = playback_generation;
                    session.segment_generation += 1; // see the in-memory branch
                    write_manifest(&session)?;
                    let _ = std::fs::remove_file(
                        session.dir.join(FINISH_FAILED_MARKER),
                    );
                    sessions.insert(capture_id.clone(), session);
                    return Ok(capture_id);
                }
            }
            // Manifest unreadable/corrupt → fall through and start fresh
            // (overwriting the bad manifest), so a poisoned file can't wedge
            // an episode forever.
        }

        let session = CaptureSession {
            capture_id: capture_id.clone(),
            sync_owner,
            episode_id,
            show,
            show_id,
            title,
            lang,
            dir,
            segments: Vec::new(),
            subtitles: None,
            audio,
            browser,
            segment_generation: 0,
            playback_generation,
        };
        write_manifest(&session)?;
        let _ = std::fs::remove_file(session.dir.join(FINISH_FAILED_MARKER));
        sessions.insert(capture_id.clone(), session);
        Ok(capture_id)
    }

    /// Take the session out of the registry for finishing (or inspection).
    pub fn take(
        &self,
        capture_id: &str,
    ) -> Result<CaptureSession, CaptureError> {
        self.activity.lock().unwrap().remove(capture_id);
        self.sessions
            .lock()
            .unwrap()
            .remove(capture_id)
            .ok_or(CaptureError::UnknownSession)
    }

    /// Atomically remove a session for finishing and register that its working
    /// directory is still in use. The permit must live through audio fallback
    /// and cleanup; its drop makes every exit path release the count.
    pub(crate) fn take_for_finish(
        &self,
        capture_id: &str,
        request: FinishRequest,
        stop: impl FnOnce(),
    ) -> Result<
        Option<(CaptureSession, crate::episode_store::PendingFinish)>,
        CaptureError,
    > {
        let lifecycle = lifecycle_lock(capture_id);
        let _guard = lifecycle.lock().unwrap();
        {
            let sessions = self.sessions.lock().unwrap();
            let Some(session) = sessions.get(capture_id) else {
                return Ok(None);
            };
            match request {
                FinishRequest::Client(generation) => {
                    if session.playback_generation != generation {
                        return Err(CaptureError::StaleGeneration);
                    }
                }
                FinishRequest::Idle(limit) => {
                    let activity = self.activity.lock().unwrap();
                    if activity
                        .get(capture_id)
                        .is_some_and(|at| at.elapsed() < limit)
                    {
                        return Ok(None);
                    }
                }
            }
        }
        // Release both inner locks before the segment-close callback.
        stop();
        // Transfer the active session to its finish permit under the same
        // store lock that guards sync validation and recording deletion.
        let lock = crate::episode_store::store_lock(capture_id);
        let _serialized = lock.lock();
        let mut sessions = self.sessions.lock().unwrap();
        let Some(session) = sessions.remove(capture_id) else {
            return Ok(None);
        };
        self.activity.lock().unwrap().remove(capture_id);
        let permit = lock.register_finish();
        Ok(Some((session, permit)))
    }
}
