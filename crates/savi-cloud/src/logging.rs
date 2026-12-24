//! Severity-tagged logging that Cloud Run understands, and a human can read.
//!
//! Cloud Run already ships stdout to Cloud Logging with no agent — but a plain
//! text line arrives as `DEFAULT` severity, which cannot be filtered, alerted
//! on, routed to a longer-retention bucket, or excluded from ingestion. One
//! JSON object per line with a `severity` field fixes all of that at once:
//! Cloud Logging parses it natively and `message` becomes the entry's summary.
//!
//! ## Why not `tracing`
//!
//! It is the ecosystem default and a fine choice for a bigger service. Here it
//! buys little and costs two things: a dependency tree (subscriber + json
//! formatter) for a crate that had NO logging framework at all, and a level
//! set that does not include `NOTICE` — a real GCP severity we want, sitting
//! between INFO and WARNING, for events that are neither routine nor wrong.
//! Expressing it through `tracing` means smuggling a field past the level API
//! and writing a custom formatter anyway. Sixty lines with no dependencies is
//! the smaller thing to own. If spans or per-request correlation are ever
//! wanted, swap this out — the call sites are macros and would not move.
//!
//! ## Two output shapes
//!
//! JSON on Cloud Run (`K_SERVICE` is set in every Cloud Run container), plain
//! text everywhere else, because a terminal full of JSON during
//! `pnpm dev:local:*` is worse than useless.

use std::sync::LazyLock;

/// The GCP severities we actually use, ordered.
///
/// Deliberately a subset. `CRITICAL`/`ALERT`/`EMERGENCY` exist in Cloud
/// Logging but mean "page someone", and nothing here does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Severity {
    /// Loop-level detail. Off by default everywhere.
    Debug,
    /// Routine, per-request. The bulk of the volume.
    Info,
    /// Notable but not wrong — a cold start, a full fold, a rebuild. The level
    /// you want when asking "did something expensive happen?" without reading
    /// every request.
    Notice,
    /// Something failed but the request survived it.
    Warning,
    /// Something failed and the caller can tell.
    Error,
}

impl Severity {
    /// The exact strings Cloud Logging recognises.
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Debug => "DEBUG",
            Severity::Info => "INFO",
            Severity::Notice => "NOTICE",
            Severity::Warning => "WARNING",
            Severity::Error => "ERROR",
        }
    }

    /// Parse a `SAVI_LOG` value. Case-insensitive; `warn` accepted for
    /// `warning` because everyone types it.
    pub fn parse(s: &str) -> Option<Severity> {
        match s.trim().to_ascii_lowercase().as_str() {
            "debug" => Some(Severity::Debug),
            "info" => Some(Severity::Info),
            "notice" => Some(Severity::Notice),
            "warning" | "warn" => Some(Severity::Warning),
            "error" => Some(Severity::Error),
            _ => None,
        }
    }
}

/// Is this process running on Cloud Run? `K_SERVICE` is injected into every
/// Cloud Run container and is the documented way to ask.
fn on_cloud_run() -> bool {
    std::env::var_os("K_SERVICE").is_some()
}

/// The floor, resolved once.
///
/// Defaults differ by where we are, because the two audiences differ. On Cloud
/// Run the logs are a record to search later, so INFO. On a developer's
/// terminal they are noise competing with the app's own output, so WARNING —
/// a full fold or a failure still speaks up, and everything routine stays
/// quiet. `SAVI_LOG` overrides either.
static MIN: LazyLock<Severity> = LazyLock::new(|| {
    std::env::var("SAVI_LOG")
        .ok()
        .and_then(|v| Severity::parse(&v))
        .unwrap_or(if on_cloud_run() {
            Severity::Info
        } else {
            Severity::Warning
        })
});

static STRUCTURED: LazyLock<bool> = LazyLock::new(on_cloud_run);

/// Would a message at this severity be printed? Exposed so a caller can skip
/// expensive formatting for a line nobody will see.
pub fn enabled(severity: Severity) -> bool {
    severity >= *MIN
}

/// Write one log line. Prefer the macros.
pub fn emit(severity: Severity, message: &str) {
    if !enabled(severity) {
        return;
    }
    if *STRUCTURED {
        // serde_json rather than hand-rolled escaping: a message containing a
        // quote or a newline would otherwise produce a broken line, and Cloud
        // Logging would silently fall back to treating it as unparsed text —
        // losing the severity, which is the entire point.
        //
        // No timestamp: Cloud Run stamps entries on receipt, within
        // milliseconds, and emitting our own would mean a time-formatting
        // dependency to say the same thing.
        println!(
            "{}",
            serde_json::json!({ "severity": severity.as_str(),
                 "message": message })
        );
    } else {
        println!("[{}] {message}", severity.as_str().to_ascii_lowercase());
    }
}

/// `savi_log!(Severity::Notice, "...")` — the others delegate here.
#[macro_export]
macro_rules! savi_log {
    ($severity:expr, $($arg:tt)*) => {{
        let severity = $severity;
        if $crate::logging::enabled(severity) {
            $crate::logging::emit(severity, &format!($($arg)*));
        }
    }};
}

#[macro_export]
macro_rules! savi_debug {
    ($($arg:tt)*) => { $crate::savi_log!($crate::logging::Severity::Debug,
         $($arg)*) };
}

#[macro_export]
macro_rules! savi_info {
    ($($arg:tt)*) => { $crate::savi_log!($crate::logging::Severity::Info,
         $($arg)*) };
}

#[macro_export]
macro_rules! savi_notice {
    ($($arg:tt)*) => { $crate::savi_log!($crate::logging::Severity::Notice,
         $($arg)*) };
}

#[macro_export]
macro_rules! savi_warn {
    ($($arg:tt)*) => { $crate::savi_log!($crate::logging::Severity::Warning,
         $($arg)*) };
}

#[macro_export]
macro_rules! savi_error {
    ($($arg:tt)*) => { $crate::savi_log!($crate::logging::Severity::Error,
         $($arg)*) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn severities_use_the_exact_strings_cloud_logging_recognises() {
        // Not cosmetic: an unrecognised value makes Cloud Logging drop the
        // field and file the entry as DEFAULT, which silently un-does the
        // retention split and every severity filter built on it.
        assert_eq!(Severity::Debug.as_str(), "DEBUG");
        assert_eq!(Severity::Info.as_str(), "INFO");
        assert_eq!(Severity::Notice.as_str(), "NOTICE");
        assert_eq!(Severity::Warning.as_str(), "WARNING");
        assert_eq!(Severity::Error.as_str(), "ERROR");
    }

    #[test]
    fn severities_order_from_quietest_to_loudest() {
        // The filter is a `>=` against this order, so getting it wrong would
        // silence errors rather than debug lines.
        assert!(Severity::Debug < Severity::Info);
        assert!(Severity::Info < Severity::Notice);
        assert!(Severity::Notice < Severity::Warning);
        assert!(Severity::Warning < Severity::Error);
    }

    #[test]
    fn parses_the_values_a_person_would_type() {
        assert_eq!(Severity::parse("WARNING"), Some(Severity::Warning));
        assert_eq!(Severity::parse(" warn "), Some(Severity::Warning));
        assert_eq!(Severity::parse("notice"), Some(Severity::Notice));
        // Unknown values fall back to the default rather than silencing
        // everything — a typo in SAVI_LOG must not turn logging off.
        assert_eq!(Severity::parse("chatty"), None);
    }

    #[test]
    fn a_structured_line_is_one_json_object_per_message() {
        // The contract Cloud Logging parses. Multi-line or unescaped output
        // would be ingested as text and lose the severity.
        let line = serde_json::json!({ "severity": Severity::Notice.as_str(),
                 "message": "a \"quoted\"\nmessage" })
        .to_string();
        assert!(!line.contains('\n'), "must be a single line: {line}");
        let back: serde_json::Value =
            serde_json::from_str(&line).expect("valid JSON");
        assert_eq!(back["severity"], "NOTICE");
        assert_eq!(back["message"], "a \"quoted\"\nmessage");
    }
}
