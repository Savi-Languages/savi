use super::{claim_run_marker, clear_run_marker, UNCLEAN_MARKER};

/// The whole mechanism exists to fire exactly once after a bad exit, so
/// both halves are worth pinning: a mechanism that never fires reports the
/// same silence it was built to end.
#[test]
fn a_clean_run_reports_nothing_and_a_dirty_one_reports_its_version() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(UNCLEAN_MARKER);

    // First ever start: nothing to report, and a marker is staked.
    assert_eq!(claim_run_marker(dir.path(), "0.51.13"), None);
    assert!(
        path.exists(),
        "this run must leave a marker to be judged by"
    );

    // Exited cleanly, so the next start finds nothing.
    clear_run_marker(dir.path());
    assert!(!path.exists());
    assert_eq!(claim_run_marker(dir.path(), "0.51.14"), None);

    // ...and this one did NOT clear it. The next start says which version
    // died, which is the difference between a count and a cause.
    assert_eq!(
        claim_run_marker(dir.path(), "0.51.15").as_deref(),
        Some("0.51.14")
    );
    // Reported once: the marker now names the CURRENT run, so a restart
    // after a clean exit is not blamed for the old crash.
    clear_run_marker(dir.path());
    assert_eq!(claim_run_marker(dir.path(), "0.51.16"), None);
}

#[test]
fn a_marker_with_no_version_in_it_is_not_reported_as_an_empty_version() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(UNCLEAN_MARKER), "  \n").unwrap();
    assert_eq!(
        claim_run_marker(dir.path(), "0.51.13"),
        None,
        "an unfinished write names no version, and \"\" is not a version",
    );
}

/// Clearing what is not there is the ordinary case on a first run.
#[test]
fn clearing_a_marker_that_was_never_written_is_not_an_error() {
    let dir = tempfile::tempdir().unwrap();
    clear_run_marker(dir.path()); // must not panic
    assert!(!dir.path().join(UNCLEAN_MARKER).exists());
}
