use super::*;

/// Rebuild `<library>/<show>/<episode>.{m4a,sidecar.json}` from the store's
/// currently-enabled takes (priority order resolves overlaps). Blocking —
/// call via `spawn_blocking`. Errors with [`CaptureError::NoEnabledTakes`] if
/// nothing is enabled (the caller guards against that).
pub fn rebuild_deliverable(
    store: &EpisodeStore,
    library_dir: &Path,
) -> Result<CondenseOutput, CaptureError> {
    // One rebuild of an episode at a time — see [`store_lock`]. Re-entrant,
    // so a caller that already holds it (a finish, mid-session) passes
    // straight through.
    let lock = store_lock(store.capture_id());
    let _serialized = lock.lock();

    let mut layers = store.enabled_layers()?;
    if layers.is_empty() {
        return Err(CaptureError::NoEnabledTakes);
    }
    // A silent old take must not win an overlap against a usable rewatch.
    // Filter BEFORE priority arbitration, including legacy take metadata.
    // Condensing only after stitching removed the silence too late: the
    // replacement audio had already been excluded from the master.
    for layer in &mut layers {
        if let Some(silences) = condense::silent_ranges(&layer.audio) {
            layer.covered =
                condense::subtract_ranges(&layer.covered, &silences);
        }
    }
    if layers.iter().all(|layer| layer.covered.is_empty()) {
        return Err(condense::CondenseError::NoAudibleAudio.into());
    }

    let (show, episode) = split_library_id(store.library_id());
    let show_dir = library_dir.join(&show);
    std::fs::create_dir_all(&show_dir)?;

    // Stitch the chosen take audio onto the media timeline, then condense.
    //
    // The intermediate is UNIQUE per rebuild. It used to be a fixed
    // `<store>/master.wav`, which two rebuilds of one episode would stitch to
    // in turn and then delete — and condense makes one ffmpeg pass per BATCH
    // of spans, so a 45-minute episode spends minutes reading this file.
    // Whichever rebuild finished first removed the other's input mid-read:
    // `condense: ffmpeg exited with status 254 — No such file or directory`.
    // The lock above now keeps the rebuilds apart; the unique name keeps them
    // from being able to collide even if a future caller slips past it.
    let steps = plan_take_stitch(&layers);
    let master = store
        .dir
        .join(format!(".master-{}.wav", uuid::Uuid::new_v4()));
    if let Err(e) = stitch_to_wav(&steps, &master) {
        // A failed stitch can still leave a partial wav behind; it is scratch
        // either way, and nothing ever looks for it again.
        let _ = std::fs::remove_file(&master);
        return Err(e);
    }

    let covered = merge_ranges(
        layers
            .iter()
            .flat_map(|l| l.covered.iter().copied())
            .collect::<Vec<_>>(),
    );
    let output = condense::condense(
        &store.subtitles_path(),
        &master,
        &show_dir,
        &episode,
        Some(&covered),
    );
    let _ = std::fs::remove_file(&master);
    let output = output?;

    // Patch sidecar title/lang + show identity from the store metadata
    // (condense only knows the file stem). show/showId travel with the
    // deliverable through upload → restore, so an episode whose take store is
    // gone still groups with its show after a display-name change.
    let sidecar_path = show_dir.join(format!("{episode}.sidecar.json"));
    if let Ok(raw) = std::fs::read_to_string(&sidecar_path) {
        if let Ok(mut sidecar) = serde_json::from_str::<Sidecar>(&raw) {
            sidecar.title = Some(
                store
                    .title()
                    .map(str::to_string)
                    .unwrap_or_else(|| episode.clone()),
            );
            if store.lang().is_some() {
                sidecar.lang = store.lang().map(str::to_string);
            }
            if store.show().is_some() {
                sidecar.show = store.show().map(str::to_string);
            }
            if store.show_id().is_some() {
                sidecar.show_id = store.show_id().map(str::to_string);
            }
            if let Ok(pretty) = serde_json::to_string_pretty(&sidecar) {
                let _ = std::fs::write(&sidecar_path, pretty);
            }
        }
    }

    Ok(output)
}
