use super::*;

#[test]
fn store_lock_is_re_entrant_on_one_thread_and_exclusive_across_threads() {
    // Nesting must not deadlock — `finish_session` holds the lock across
    // `rebuild_deliverable`, which takes it again.
    let lock = store_lock("reentrant-ep");
    let outer = lock.lock();
    let inner = lock.lock();
    drop(inner);
    drop(outer);

    // And two threads must not be inside it at once. Each bumps a counter
    // under the lock and checks nobody else is in; without exclusion the
    // sleep makes the overlap near-certain.
    let inside = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let overlaps = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let threads: Vec<_> = (0..4)
        .map(|_| {
            let inside = Arc::clone(&inside);
            let overlaps = Arc::clone(&overlaps);
            std::thread::spawn(move || {
                use std::sync::atomic::Ordering::SeqCst;
                let lock = store_lock("exclusive-ep");
                let _held = lock.lock();
                if inside.fetch_add(1, SeqCst) != 0 {
                    overlaps.fetch_add(1, SeqCst);
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
                inside.fetch_sub(1, SeqCst);
            })
        })
        .collect();
    for t in threads {
        t.join().unwrap();
    }
    assert_eq!(overlaps.load(std::sync::atomic::Ordering::SeqCst), 0);
}

/// Two finishes of the SAME episode, overlapping — the shape that cost a
/// real 45-minute episode its deliverable (netflix_81766269, 2026-09-15).
///
/// Before the store lock this failed two ways at once: the finishes wrote
/// `episode.json` from private snapshots, so the last one to persist
/// dropped the other's take from `take_order` (orphaning its audio and
/// leaving `next_take_seq` aimed at a directory that already existed), and
/// both rebuilds stitched to one fixed `master.wav` and deleted it when
/// done, so the slower one's ffmpeg read a file that was gone:
/// `ffmpeg exited with status 254 ... No such file or directory`.
#[test]
fn two_overlapping_finishes_keep_both_takes_and_both_rebuilds_succeed() {
    if !ffmpeg_available() {
        eprintln!("skipping two_overlapping_finishes: ffmpeg not on PATH");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let lib = tmp.path().join("library");
    std::fs::create_dir_all(&lib).unwrap();
    let subs = format!(
        "{}{}",
        line(1, "00", "02", "uno"),
        line(2, "04", "05", "dos")
    );
    // Two takes covering different halves, as two sessions of one episode.
    let audio: Vec<PathBuf> = vec![
        tone(tmp.path(), "a.m4a", 440, 6),
        tone(tmp.path(), "b.m4a", 660, 6),
    ];

    // Both threads run the finish sequence: open the store, write the
    // subtitles, append a take, rebuild. Released together so they overlap
    // inside the store, which is the whole point.
    let start = Arc::new(std::sync::Barrier::new(audio.len()));
    let threads: Vec<_> = audio
        .into_iter()
        .enumerate()
        .map(|(i, take)| {
            let (lib, subs, start) =
                (lib.clone(), subs.clone(), Arc::clone(&start));
            std::thread::spawn(
                move || -> Result<CondenseOutput, CaptureError> {
                    start.wait();
                    let lock = store_lock("ep");
                    let _serialized = lock.lock();
                    let mut store = EpisodeStore::open_or_create(
                        &lib,
                        "ep",
                        "ep",
                        Some("Show".into()),
                        None,
                        Some("Ep".into()),
                        Some("es".into()),
                        "srt",
                    )?;
                    store.write_subtitles(&subs, "srt")?;
                    store.add_take(
                        &take,
                        vec![(i as i64 * 3000, i as i64 * 3000 + 3000)],
                        i as i64,
                    )?;
                    rebuild_deliverable(&store, &lib)
                },
            )
        })
        .collect();
    for (i, t) in threads.into_iter().enumerate() {
        t.join()
            .unwrap()
            .unwrap_or_else(|e| panic!("finish {i} failed: {e}"));
    }

    // Neither take was lost, and the sequence still points past them.
    let store = EpisodeStore::open(&lib, "ep").unwrap().unwrap();
    assert_eq!(store.take_ids(), &["take-0001", "take-0002"]);
    assert_eq!(store.takes().unwrap().len(), 2);
    assert!(
        !store.takes_dir().join("take-0003").exists(),
        "no take may exist outside take_order"
    );
    assert!(store.take_audio_path("take-0001").exists());
    assert!(store.take_audio_path("take-0002").exists());
    assert!(lib.join("Show").join("Ep.m4a").exists());
}

#[test]
fn a_rebuild_leaves_no_scratch_wav_behind() {
    if !ffmpeg_available() {
        eprintln!(
            "skipping a_rebuild_leaves_no_scratch_wav_behind: ffmpeg \
             not on PATH"
        );
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let lib = tmp.path().join("library");
    let take = tone(tmp.path(), "t.m4a", 440, 6);
    let mut store = EpisodeStore::open_or_create(
        &lib,
        "ep",
        "ep",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        Some("es".into()),
        "srt",
    )
    .unwrap();
    store
        .write_subtitles(&line(1, "00", "02", "uno"), "srt")
        .unwrap();
    store.add_take(&take, vec![(0, 6000)], 1).unwrap();
    rebuild_deliverable(&store, &lib).unwrap();

    // The stitch intermediate is scratch — a 45-minute episode's is
    // hundreds of megabytes, and it used to be left behind whenever the
    // stitch itself failed.
    let leftovers: Vec<_> = std::fs::read_dir(&store.dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".wav"))
        .collect();
    assert!(
        leftovers.is_empty(),
        "scratch left in the store: {leftovers:?}"
    );
}
