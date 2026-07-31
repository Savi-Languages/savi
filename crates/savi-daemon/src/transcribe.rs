//! The transcription seam for ambient capture: speech samples in, detected
//! language + text out. The real implementation is whisper.cpp via whisper-rs,
//! gated behind the `whisper` cargo feature so the fast test loop never needs
//! a C++ toolchain — tests script [`FakeTranscriber`] instead.
//!
//! Privacy: transcription happens entirely in-process on in-memory samples;
//! callers drop both the audio and the returned text after tokenization.

use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Debug, Clone)]
pub struct Transcription {
    /// Whisper's detected language code (e.g. `en`, `es`); `und` when unknown.
    pub lang: String,
    pub text: String,
}

#[derive(Debug, thiserror::Error)]
pub enum TranscribeError {
    #[error("transcriber unavailable: {0}")]
    Unavailable(String),
    #[error("transcription failed: {0}")]
    Failed(String),
}

pub trait Transcriber: Send + Sync {
    /// `samples` are 16 kHz mono f32 in [-1, 1] — whisper's native format.
    fn transcribe(&self, samples_16k_mono: &[f32]) -> Result<Transcription, TranscribeError>;
}

/// Scripted test double: returns its `(lang, text)` entries in order, wrapping.
pub struct FakeTranscriber {
    script: Vec<(String, String)>,
    calls: AtomicUsize,
}

impl FakeTranscriber {
    pub fn new(script: Vec<(&str, &str)>) -> Self {
        Self {
            script: script.into_iter().map(|(l, t)| (l.to_string(), t.to_string())).collect(),
            calls: AtomicUsize::new(0),
        }
    }

    pub fn calls(&self) -> usize {
        self.calls.load(Ordering::Relaxed)
    }
}

impl Transcriber for FakeTranscriber {
    fn transcribe(&self, _samples: &[f32]) -> Result<Transcription, TranscribeError> {
        let n = self.calls.fetch_add(1, Ordering::Relaxed);
        let (lang, text) = self.script[n % self.script.len()].clone();
        Ok(Transcription { lang, text })
    }
}

/// Strip whisper's non-speech annotations from a transcript.
///
/// Whisper narrates what it could not transcribe — `[INAUDIBLE]`,
/// `[BLANK_AUDIO]`, `[MUSIC]`, `(applause)`, `(risas)`, `♪ … ♪` — and those are
/// commentary about the audio, not words anyone said. Left in, they reach
/// `reportable_lemmas`, which splits on non-alphabetic characters and happily
/// yields `inaudible` as a Spanish lemma. It then enters the word list, the
/// coverage chart and the reviewer as a word the user "met", and being
/// append-only, it cannot be taken back out.
///
/// Ambient capture makes this near-certain rather than theoretical: every
/// window of music or silence that clears the VAD transcribes to exactly one
/// of these.
///
/// Bracketed and parenthesised spans go entirely — whisper uses them only for
/// annotation, never for speech. Unclosed brackets are dropped to end of
/// string, since a truncated annotation is still an annotation.
pub fn strip_annotations(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut depth = 0usize;
    for ch in text.chars() {
        match ch {
            '[' | '(' => depth += 1,
            ']' | ')' => depth = depth.saturating_sub(1),
            // Music markers come as a bare pair around (or instead of) lyrics.
            '\u{266a}' | '\u{266b}' | '\u{266c}' | '\u{2669}' => {}
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    // Collapse the whitespace the removals left behind.
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod annotation_tests {
    use super::strip_annotations;

    #[test]
    fn removes_whispers_own_commentary() {
        // The founder's logs: ambient windows of music and silence transcribe
        // to exactly this, and `[INAUDIBLE]` was becoming the lemma
        // `inaudible` in their vocabulary.
        assert_eq!(strip_annotations("[INAUDIBLE]"), "");
        assert_eq!(strip_annotations("[BLANK_AUDIO]"), "");
        assert_eq!(strip_annotations("[Music]"), "");
        assert_eq!(strip_annotations("(applause)"), "");
        assert_eq!(strip_annotations("[Música]"), "");
        assert_eq!(strip_annotations("\u{266a} la la la \u{266a}"), "la la la");
    }

    #[test]
    fn keeps_the_speech_around_an_annotation() {
        assert_eq!(strip_annotations("Hola [INAUDIBLE] qué tal"), "Hola qué tal");
        assert_eq!(strip_annotations("(risas) No sé qué más querés"), "No sé qué más querés");
    }

    #[test]
    fn drops_an_unclosed_annotation_rather_than_leaking_it() {
        // A truncated window can end mid-annotation; the tail is still not
        // speech.
        assert_eq!(strip_annotations("Bueno [INAUDIBLE"), "Bueno");
    }

    #[test]
    fn leaves_ordinary_text_alone() {
        assert_eq!(strip_annotations("No sé qué más querés"), "No sé qué más querés");
        // Whitespace normalizes, which is harmless and keeps the tokenizer's
        // input tidy.
        assert_eq!(strip_annotations("  dos   palabras  "), "dos palabras");
    }
}

#[cfg(feature = "whisper")]
pub use real::WhisperTranscriber;

#[cfg(feature = "whisper")]
mod real {
    use super::{TranscribeError, Transcriber, Transcription};
    use std::path::Path;

    /// whisper.cpp in-process (Metal on macOS). One context per daemon; a
    /// fresh state per window keeps calls independent.
    pub struct WhisperTranscriber {
        ctx: whisper_rs::WhisperContext,
    }

    impl WhisperTranscriber {
        pub fn new(model: &Path) -> Result<Self, TranscribeError> {
            // whisper.cpp and GGML log per-token decode traces to stderr from
            // inside the C library, which `FullParams::set_print_*` does not
            // govern. Routing them into whisper-rs's hooks silences them: we
            // build without its `log_backend`/`tracing_backend` features, so
            // the hooks have nowhere to forward to. Idempotent by contract.
            whisper_rs::install_logging_hooks();
            let path = model
                .to_str()
                .ok_or_else(|| TranscribeError::Unavailable("non-utf8 model path".into()))?;
            let ctx = whisper_rs::WhisperContext::new_with_params(
                path,
                whisper_rs::WhisperContextParameters::default(),
            )
            .map_err(|e| TranscribeError::Unavailable(format!("whisper model load: {e}")))?;
            Ok(Self { ctx })
        }
    }

    impl Transcriber for WhisperTranscriber {
        fn transcribe(&self, samples: &[f32]) -> Result<Transcription, TranscribeError> {
            let mut state =
                self.ctx.create_state().map_err(|e| TranscribeError::Failed(e.to_string()))?;
            let mut params =
                whisper_rs::FullParams::new(whisper_rs::SamplingStrategy::Greedy { best_of: 1 });
            params.set_language(Some("auto"));
            params.set_print_progress(false);
            params.set_print_special(false);
            params.set_print_realtime(false);
            params.set_print_timestamps(false);
            state
                .full(params, samples)
                .map_err(|e| TranscribeError::Failed(e.to_string()))?;

            let lang_id = state
                .full_lang_id_from_state()
                .map_err(|e| TranscribeError::Failed(e.to_string()))?;
            let lang = whisper_rs::get_lang_str(lang_id).unwrap_or("und").to_string();

            let n_segments =
                state.full_n_segments().map_err(|e| TranscribeError::Failed(e.to_string()))?;
            let mut text = String::new();
            for i in 0..n_segments {
                if let Ok(seg) = state.full_get_segment_text(i) {
                    text.push_str(seg.trim());
                    text.push(' ');
                }
            }
            // Strip before anyone downstream sees it: the ambient pipeline
            // tokenizes this text straight into encounters, and those are
            // append-only.
            Ok(Transcription { lang, text: super::strip_annotations(&text) })
        }
    }

    /// Live smoke test — needs a model file. Run manually:
    /// `SAVI_WHISPER_MODEL=~/.../ggml-small.bin cargo test -p savi-daemon --features whisper live_whisper -- --ignored --nocapture`
    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        #[ignore = "needs a whisper model file; run manually"]
        fn live_whisper_transcribes_without_error() {
            let model = std::env::var("SAVI_WHISPER_MODEL").expect("set SAVI_WHISPER_MODEL");
            let t = WhisperTranscriber::new(std::path::Path::new(&model)).expect("load model");
            let result = t.transcribe(&vec![0.0f32; 32_000]).expect("transcribe silence");
            println!("lang={} text={:?}", result.lang, result.text);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fake_transcriber_scripts_results_in_order() {
        let fake = FakeTranscriber::new(vec![("es", "hola gato"), ("en", "hello cat")]);
        assert_eq!(fake.transcribe(&[0.0; 16_000]).unwrap().lang, "es");
        assert_eq!(fake.transcribe(&[0.0; 16_000]).unwrap().text, "hello cat");
        assert_eq!(fake.transcribe(&[0.0; 16_000]).unwrap().lang, "es"); // wraps
        assert_eq!(fake.calls(), 3);
    }
}
