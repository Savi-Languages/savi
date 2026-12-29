use super::*;

#[test]
fn create_add_takes_and_round_trip_through_a_reopen() {
    let tmp = tempfile::tempdir().unwrap();
    let lib = tmp.path();
    let src = dummy_audio(lib, "src.m4a");

    let mut store = EpisodeStore::open_or_create(
        lib,
        "netflix:81",
        "netflix_81",
        Some("My Show".into()),
        None,
        Some("Ep 1".into()),
        Some("ja".into()),
        "srt",
    )
    .unwrap();
    assert_eq!(store.library_id(), "My Show/Ep 1");
    store
        .write_subtitles("1\n00:00:00,000 --> 00:00:01,000\nhi\n", "srt")
        .unwrap();
    let t1 = store.add_take(&src, vec![(0, 1_200_000)], 1000).unwrap();
    let t2 = store
        .add_take(&src, vec![(900_000, 2_100_000)], 2000)
        .unwrap();
    assert_eq!((t1.as_str(), t2.as_str()), ("take-0001", "take-0002"));

    // Reopen from disk: order, metadata, and take records survive.
    let reopened = EpisodeStore::open(lib, "netflix_81").unwrap().unwrap();
    assert_eq!(reopened.take_ids(), &["take-0001", "take-0002"]);
    let takes = reopened.takes().unwrap();
    assert_eq!(takes.len(), 2);
    assert_eq!(takes[0].covered_ranges, vec![(0, 1_200_000)]);
    assert_eq!(takes[0].duration_ms, 1_200_000);
    assert!(takes[0].enabled && takes[1].enabled);
    assert_eq!(takes[1].created_at_ms, 2000);
    assert!(reopened.take_audio_path("take-0001").exists());
    assert_eq!(
        reopened.subtitles_path(),
        reopened.dir.join("subtitles.srt")
    );
}

#[test]
fn open_or_create_resumes_keeping_library_id_and_order() {
    let tmp = tempfile::tempdir().unwrap();
    let lib = tmp.path();
    let src = dummy_audio(lib, "src.m4a");

    let mut a = EpisodeStore::open_or_create(
        lib,
        "ep",
        "ep",
        Some("Show".into()),
        None,
        Some("First Name".into()),
        None,
        "srt",
    )
    .unwrap();
    a.add_take(&src, vec![(0, 1000)], 1).unwrap();
    let library_id = a.library_id().to_string();

    // Re-capture with a DIFFERENT scraped title → same store, same path,
    // existing take preserved, metadata refreshed.
    let b = EpisodeStore::open_or_create(
        lib,
        "ep",
        "ep",
        Some("Show".into()),
        None,
        Some("Drifted Name".into()),
        Some("ja".into()),
        "srt",
    )
    .unwrap();
    assert_eq!(
        b.library_id(),
        library_id,
        "library_id stays put across re-captures"
    );
    assert_eq!(b.take_ids(), &["take-0001"], "existing take kept");
    assert_eq!(b.title(), Some("Drifted Name"));
    assert_eq!(b.lang(), Some("ja"));
}

#[test]
fn refresh_show_name_updates_same_show_only_and_is_idempotent() {
    let tmp = tempfile::tempdir().unwrap();
    let lib = tmp.path();
    let mk = |cid: &str, show: &str, show_id: Option<&str>| {
        EpisodeStore::open_or_create(
            lib,
            cid,
            cid,
            Some(show.into()),
            show_id.map(str::to_string),
            Some(format!("Ep {cid}")),
            None,
            "srt",
        )
        .unwrap();
    };
    mk("e1", "Go! Live Your Way", Some("netflix:80"));
    mk("e2", "Go! Live Your Way", Some("netflix:80"));
    mk("other", "Other Show", Some("netflix:99"));
    mk("noid", "Go! Live Your Way", None);

    let updated = EpisodeStore::refresh_show_name(
        lib,
        "netflix:80",
        "Go! Vive a tu Manera",
    );
    assert_eq!(updated, 2, "both same-show siblings rewritten");

    let show_of = |cid: &str| {
        EpisodeStore::open(lib, cid)
            .unwrap()
            .unwrap()
            .record
            .show
            .unwrap()
    };
    assert_eq!(show_of("e1"), "Go! Vive a tu Manera");
    assert_eq!(show_of("e2"), "Go! Vive a tu Manera");
    assert_eq!(show_of("other"), "Other Show", "different show untouched");
    assert_eq!(
        show_of("noid"),
        "Go! Live Your Way",
        "no stable id → never renamed"
    );

    // Same name again → nothing left to rewrite.
    assert_eq!(
        EpisodeStore::refresh_show_name(
            lib,
            "netflix:80",
            "Go! Vive a tu Manera"
        ),
        0
    );
}

#[test]
fn distinct_episodes_that_sanitize_alike_get_unique_paths() {
    let tmp = tempfile::tempdir().unwrap();
    let lib = tmp.path();
    let a = EpisodeStore::open_or_create(
        lib,
        "a",
        "a",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        None,
        "srt",
    )
    .unwrap();
    let b = EpisodeStore::open_or_create(
        lib,
        "b",
        "b",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        None,
        "srt",
    )
    .unwrap();
    assert_eq!(a.library_id(), "Show/Ep");
    assert_eq!(b.library_id(), "Show/Ep (2)", "collision suffixed");

    let index = store_index(lib);
    assert_eq!(index.get("Show/Ep").map(|m| m.take_count), Some(0));
    assert_eq!(index.get("Show/Ep (2)").map(|m| m.take_count), Some(0));
    // Distinct capture ids even though the paths collide-and-suffix.
    assert_eq!(
        index.get("Show/Ep").map(|m| m.capture_id.as_str()),
        Some("a")
    );
    assert_eq!(
        index.get("Show/Ep (2)").map(|m| m.capture_id.as_str()),
        Some("b")
    );
}

#[test]
fn enable_reorder_delete_and_find_by_library_id() {
    let tmp = tempfile::tempdir().unwrap();
    let lib = tmp.path();
    let src = dummy_audio(lib, "src.m4a");

    let mut store = EpisodeStore::open_or_create(
        lib,
        "ep",
        "ep",
        Some("S".into()),
        None,
        Some("E".into()),
        None,
        "srt",
    )
    .unwrap();
    store.add_take(&src, vec![(0, 1000)], 1).unwrap();
    store.add_take(&src, vec![(1000, 2000)], 2).unwrap();

    store.set_enabled("take-0001", false).unwrap();
    assert!(!store.take("take-0001").unwrap().enabled);

    store
        .set_order(vec!["take-0002".into(), "take-0001".into()])
        .unwrap();
    assert_eq!(store.take_ids(), &["take-0002", "take-0001"]);
    // A non-permutation is rejected.
    assert!(store.set_order(vec!["take-0002".into()]).is_err());
    assert!(store
        .set_order(vec!["take-0002".into(), "take-9999".into()])
        .is_err());

    // Resolve back from the deliverable path.
    let found = EpisodeStore::find_by_library_id(lib, "S/E")
        .unwrap()
        .unwrap();
    assert_eq!(found.take_ids().len(), 2);
    assert!(EpisodeStore::find_by_library_id(lib, "S/missing")
        .unwrap()
        .is_none());

    store.delete_take("take-0001").unwrap();
    assert_eq!(store.take_ids(), &["take-0002"]);
    assert!(!store.take_audio_path("take-0001").exists());
    assert!(store.take("take-0001").is_err());
}

// ── Rebuild (gated on ffmpeg) ────────────────────────────────────────
