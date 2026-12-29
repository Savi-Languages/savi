use super::*;

/// `cargo run -p savi-cloud` must keep meaning "run the server".
///
/// SV-23 added a second binary (`train-weights`) and, without
/// `default-run`, cargo refuses to guess — which broke
/// `scripts/dev-local.sh` and every documented `cargo run -p savi-cloud`
/// invocation. Nothing in the build catches that: the crate compiles fine
/// and only fails at run time, in a script.
#[test]
fn cargo_run_has_an_unambiguous_default_binary() {
    let manifest =
        include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml"));
    let bins = manifest.matches("[[bin]]").count();
    if bins > 0 || manifest.contains("default-run") {
        assert!(
            manifest.contains(r#"default-run = "savi-cloud""#),
            "savi-cloud declares extra binaries, so it MUST set \
             `default-run = \"savi-cloud\"` in [package] — otherwise \
             `cargo run -p savi-cloud` becomes ambiguous and dev-local.sh \
             fails at run time with no compile error to warn you"
        );
    }
}

#[test]
fn all_migration_files_are_embedded_in_order() {
    // The deployed container has no migrations/ directory — the SQL is
    // embedded at compile time. A file on disk that never made it into
    // MIGRATIONS therefore just doesn't run, and the omission surfaces only
    // in production, as "relation does not exist" on the first request that
    // touches the new table. Catch it here instead.
    let dir =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    let mut on_disk: Vec<String> = std::fs::read_dir(&dir)
        .expect("migrations directory")
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".sql"))
        .collect();
    on_disk.sort();

    let embedded: Vec<String> =
        MIGRATIONS.iter().map(|(n, _)| n.to_string()).collect();
    assert_eq!(
        embedded, on_disk,
        "MIGRATIONS is out of sync with crates/savi-cloud/migrations/ — \
         add the new file to the MIGRATIONS array in store/migrations.rs"
    );

    // Filenames sort in apply order, so the embedded order must match the
    // sorted directory listing exactly (asserted above) — and no entry may
    // be empty, which would silently no-op.
    for (name, sql) in MIGRATIONS {
        assert!(!sql.trim().is_empty(), "migration {name} is empty");
    }
}

mod events;
mod media;
mod settings;
