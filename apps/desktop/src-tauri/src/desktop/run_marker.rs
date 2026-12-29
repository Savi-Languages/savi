use super::*;

// ── Did the last run end on its own terms? ────────────────────────────────
//
// A crash reports NOTHING. When the daemon took the whole process down with
// STATUS_STACK_BUFFER_OVERRUN — freeing a stack pointer the first time it
// tapped a process — analytics recorded silence: no event, no exception, no
// trace that anything had gone wrong, while capture simply never worked. A
// process cannot file its own death certificate, so the next start does it.
//
// A marker file written at startup and removed on a clean exit. Finding one
// still there means the previous run did not get to remove it. That covers a
// force-quit as well as a crash, which is why the event says "did not exit
// cleanly" rather than "crashed" — the honest claim, and still the one worth
// alerting on, because neither should be common.
pub(super) const UNCLEAN_MARKER: &str = "running.marker";

/// Read + clear any marker, then stake a fresh one for this run.
pub(super) fn claim_run_marker(
    config_dir: &std::path::Path,
    version: &str,
) -> Option<String> {
    let path = config_dir.join(UNCLEAN_MARKER);
    // Whatever version wrote it, so a crash can be attributed to a release
    // rather than merely counted.
    // An empty file is a marker whose write did not finish; it proves a run
    // happened but names no version, and reporting `previous_version: ""`
    // would be worse than reporting nothing.
    let previous = std::fs::read_to_string(&path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Err(e) = std::fs::write(&path, version) {
        eprintln!(
            "savi: could not write the run marker ({e}); an unclean exit \
             will go unreported"
        );
    }
    previous
}

pub(super) fn clear_run_marker(config_dir: &std::path::Path) {
    let path = config_dir.join(UNCLEAN_MARKER);
    if let Err(e) = std::fs::remove_file(&path) {
        if e.kind() != std::io::ErrorKind::NotFound {
            eprintln!(
                "savi: could not clear the run marker ({e}); the next \
                 start will report a false unclean exit"
            );
        }
    }
}
