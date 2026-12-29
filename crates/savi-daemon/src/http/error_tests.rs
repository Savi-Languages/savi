use super::*;

#[test]
fn every_error_carries_a_code_even_when_nobody_set_one() {
    assert_eq!(ApiError::bad_request("x").code_or_default(), "bad_request");
    assert_eq!(ApiError::not_found("x").code_or_default(), "not_found");
    assert_eq!(ApiError::conflict("x").code_or_default(), "conflict");
    assert_eq!(ApiError::internal("x").code_or_default(), "internal");
    assert_eq!(ApiError::upstream("x").code_or_default(), "upstream_failed");
}

#[test]
fn the_body_names_the_component_and_the_code_beside_the_unchanged_error() {
    let b = ApiError::internal("disk on fire").body();
    assert_eq!(b["error"], "disk on fire");
    assert_eq!(b["component"], "daemon");
    assert_eq!(b["code"], "internal");

    let named = ApiError::upstream("ffmpeg died")
        .at("daemon.condense", "condense_failed");
    assert_eq!(named.body()["component"], "daemon.condense");
    assert_eq!(named.body()["code"], "condense_failed");
}

#[test]
fn a_store_failure_names_the_store() {
    let e: ApiError = rusqlite::Error::QueryReturnedNoRows.into();
    assert_eq!(e.component_or_default(), "daemon.store");
    assert_eq!(e.code_or_default(), "store_failed");
}

#[test]
fn the_log_line_names_component_code_status_and_message() {
    let e = ApiError::upstream("ffmpeg died")
        .at("daemon.condense", "condense_failed");
    let line = e.log_line();
    assert!(line.contains("daemon.condense/condense_failed"), "{line}");
    assert!(line.contains("502"), "{line}");
    assert!(line.contains("ffmpeg died"), "{line}");
}
