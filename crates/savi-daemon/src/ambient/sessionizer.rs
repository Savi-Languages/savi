use super::*;

/// Silence longer than this ends an ambient run — the same idle threshold the
/// engagement clock uses for a paused video.
pub const AMBIENT_RUN_GAP_MS: i64 = 60_000;

/// One speech window's identity + timing, as the sessionizer sees it.
struct AmbientRun {
    bundle_id: String,
    lang: String,
    started_at_ms: i64,
    last_end_ms: i64,
    engaged_ms: i64,
    /// Speech only — the window durations, WITHOUT the thinking gaps that
    /// `engaged_ms` credits. Measured WPM divides by this (SV-30).
    speaking_ms: i64,
    /// Whitespace tokens whisper heard across the run's windows.
    spoken_tokens: i64,
}

/// Folds per-app speech windows into engagement sessions. Pure — the engine
/// drives it, tests drive it directly.
pub struct AmbientSessionizer {
    open: Option<AmbientRun>,
    /// Host UTC offset at construction, stamped onto every emitted session.
    pub(super) tz_offset_min: i32,
}

impl AmbientSessionizer {
    pub fn new(tz_offset_min: i32) -> Self {
        Self {
            open: None,
            tz_offset_min,
        }
    }

    /// Record one transcribed speech window (`spoken_tokens` = whitespace
    /// tokens whisper heard in it). Returns any session this window CLOSED
    /// (by app change, language change, a long gap, or the 5-minute chunk
    /// cap — sessions are immutable once stored, so long runs must arrive as
    /// several rows, exactly like the UI clock's chunking).
    pub fn push(
        &mut self,
        bundle_id: &str,
        lang: &str,
        window_start_ms: i64,
        window_end_ms: i64,
        spoken_tokens: i64,
    ) -> Option<savi_core::engagement::EngagementSession> {
        use savi_core::engagement::MAX_SESSION_MS;
        let duration = (window_end_ms - window_start_ms).max(0);

        let mut emitted = None;
        let continues = self.open.as_ref().is_some_and(|run| {
            // The thinking gap since the last prompt is part of the credit, so
            // it participates in the cap check too.
            let gap = (window_start_ms - run.last_end_ms)
                .clamp(0, AMBIENT_RUN_GAP_MS + 1);
            run.bundle_id == bundle_id
                && run.lang == lang
                && window_start_ms - run.last_end_ms <= AMBIENT_RUN_GAP_MS
                // Close BEFORE the cap is crossed: the server clamps at
                // MAX_SESSION_MS, so an overshooting row would silently lose
                // the overshoot on ingest.
                && run.engaged_ms + gap + duration <= MAX_SESSION_MS
        });
        if !continues {
            emitted = self.flush();
        }

        match &mut self.open {
            Some(run) => {
                // Prompt + the thinking pause that preceded it (the run-gap
                // check above already bounded the pause at a minute).
                run.engaged_ms +=
                    duration + (window_start_ms - run.last_end_ms).max(0);
                run.last_end_ms = window_end_ms.max(run.last_end_ms);
                run.speaking_ms += duration;
                run.spoken_tokens += spoken_tokens.max(0);
            }
            None => {
                self.open = Some(AmbientRun {
                    bundle_id: bundle_id.to_string(),
                    lang: lang.to_string(),
                    started_at_ms: window_start_ms,
                    last_end_ms: window_end_ms,
                    engaged_ms: duration,
                    speaking_ms: duration,
                    spoken_tokens: spoken_tokens.max(0),
                });
            }
        }
        emitted
    }

    /// Record a voiced BLIP — speech too short to transcribe (a drill prompt,
    /// a one-word confirmation). It cannot OPEN a run: with no transcription
    /// there is no detected language to file it under, and the studied-language
    /// policy gate never ran. But an open run of the same app already proved
    /// its language, and the blip is exactly the kind of prompt the run's
    /// thinking-gap credit exists for — so it extends that run under the same
    /// gap and cap rules. `speaking_ms`/`spoken_tokens` are deliberately NOT
    /// touched: measured WPM must divide by transcribed speech only.
    pub fn extend_if_open(
        &mut self,
        bundle_id: &str,
        start_ms: i64,
        end_ms: i64,
    ) {
        use savi_core::engagement::MAX_SESSION_MS;
        let Some(run) = &mut self.open else { return };
        if run.bundle_id != bundle_id {
            return; // someone else's blip must not stretch this run
        }
        let gap = (start_ms - run.last_end_ms).max(0);
        let duration = (end_ms - start_ms).max(0);
        if gap > AMBIENT_RUN_GAP_MS
            || run.engaged_ms + gap + duration > MAX_SESSION_MS
        {
            return; // past the gap (idle flush will close it) or the row cap
        }
        run.engaged_ms += gap + duration;
        run.last_end_ms = end_ms.max(run.last_end_ms);
    }

    /// Emit the open run if the world has gone quiet — called from the
    /// engine's idle path so sessions land promptly instead of at shutdown.
    pub fn flush_if_idle(
        &mut self,
        now_ms: i64,
    ) -> Option<savi_core::engagement::EngagementSession> {
        match &self.open {
            Some(run) if now_ms - run.last_end_ms > AMBIENT_RUN_GAP_MS => {
                self.flush()
            }
            _ => None,
        }
    }

    /// Emit whatever is open (shutdown).
    pub fn flush(
        &mut self,
    ) -> Option<savi_core::engagement::EngagementSession> {
        let run = self.open.take()?;
        if run.engaged_ms <= 0 {
            return None;
        }
        // Both-or-neither, matching EngagementSession::sanitize — a run whose
        // windows carried no tokens has no WPM datum to offer.
        let has_stats = run.speaking_ms > 0 && run.spoken_tokens > 0;
        Some(savi_core::engagement::EngagementSession {
            id: uuid::Uuid::new_v4().to_string(),
            kind: savi_core::engagement::ActivityKind::Ambient,
            lang: run.lang,
            source: Some(format!("ambient:{}", run.bundle_id)),
            engaged_ms: run.engaged_ms,
            started_at_ms: run.started_at_ms,
            ended_at_ms: run.last_end_ms,
            tz_offset_min: self.tz_offset_min,
            speaking_ms: has_stats.then_some(run.speaking_ms),
            spoken_token_count: has_stats.then_some(run.spoken_tokens),
            gloss_mode: None,
            created_at_ms: run.last_end_ms,
        })
    }
}

/// The host's UTC offset in minutes east, for stamping ambient sessions —
/// they have no webview to ask, unlike every other session producer.
#[cfg(unix)]
pub fn host_tz_offset_min() -> i32 {
    // SAFETY: localtime_r with valid pointers; tm_gmtoff is seconds east of
    // UTC on the BSD/GNU tm struct (macOS and Linux both).
    unsafe {
        let now = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        if libc::localtime_r(&now, &mut tm).is_null() {
            return 0;
        }
        (tm.tm_gmtoff / 60) as i32
    }
}

#[cfg(not(unix))]
pub fn host_tz_offset_min() -> i32 {
    0 // Windows daemon has no tap yet; UTC attribution is the honest fallback.
}

// ── Speech gate (energy VAD) ──────────────────────────────────────────────
