use super::*;

impl TapHub {
    /// Drain every live tap once, routing by mode. Bounded per tap so a busy
    /// source can't starve the loop. Control events flush before any ambient
    /// chunk (and gate them) so Paused/Resumed ordering is never violated.
    pub(super) fn route_chunks(inner: &mut HubInner) -> bool {
        let mut drop_ambient = false;

        while let Some(event) = inner.ambient_ctrl.pop_front() {
            match &inner.ambient_tx {
                Some(tx) => match tx.try_send(event) {
                    Ok(()) => {}
                    Err(TrySendError::Full(event)) => {
                        inner.ambient_ctrl.push_front(event);
                        // consumer lagging — retry next tick, gate chunks
                        break;
                    }
                    Err(TrySendError::Disconnected(_)) => {
                        drop_ambient = true;
                        break;
                    }
                },
                None => break, // no consumer yet — deliver when one attaches
            }
        }
        let ambient_gated = !inner.ambient_ctrl.is_empty();

        let mut got = false;
        let focused = matches!(inner.mode, Mode::Focused { .. });
        for tap in inner.taps.values_mut() {
            for _ in 0..64 {
                let Some(chunk) = tap.source.poll_chunk() else {
                    break;
                };
                got = true;
                if focused {
                    // Queue for the MIX below — see `focus_pending`. Never
                    // forward a single tap's chunk directly: with two family
                    // taps live (two Chrome instances), direct forwarding
                    // interleaves one tap's silence into the other's audio.
                    if inner.focus_rate.is_none() {
                        inner.focus_rate = Some(chunk.sample_rate_hz);
                    }
                    if inner.focus_rate == Some(chunk.sample_rate_hz) {
                        inner
                            .focus_pending
                            .entry(tap.handle.id)
                            .or_default()
                            .extend(chunk.samples.iter().copied());
                    } else {
                        // Rate disagreement should be impossible (every family
                        // tap hears the same output device); dropping loudly
                        // beats writing a wav at the wrong rate.
                        eprintln!(
                            "savi: tap {} rate {} != mix rate {:?} — chunk \
                                 dropped",
                            tap.handle.bundle_id,
                            chunk.sample_rate_hz,
                            inner.focus_rate
                        );
                    }
                } else if ambient_gated {
                    // Undelivered ctrl ahead of us — dropping beats reordering.
                } else if let Some(tx) = &inner.ambient_tx {
                    match tx.try_send(AmbientEvent::Chunk(TaggedChunk {
                        bundle_id: tap.handle.bundle_id.clone(),
                        owner: tap.handle.owner,
                        chunk,
                    })) {
                        Ok(()) | Err(TrySendError::Full(_)) => {}
                        Err(TrySendError::Disconnected(_)) => {
                            drop_ambient = true
                        }
                    }
                }
            }
        }
        if focused {
            Self::emit_focused_mix(inner);
        }
        if drop_ambient {
            inner.ambient_tx = None;
            inner.ambient_ctrl.clear();
        }
        got
    }

    /// Sum the queued family-tap samples and send one mixed chunk downstream.
    ///
    /// Emits the span every LIVE tap has delivered (the queues' common
    /// prefix), so streams stay time-aligned. A tap that stops delivering
    /// (its process died mid-session) would stall that minimum forever, so
    /// once the deepest queue holds more than [`FOCUS_LAGGARD_MS`] the empty
    /// laggards are treated as silent and the mix moves on — the rescan
    /// removes dead taps within a few seconds.
    fn emit_focused_mix(inner: &mut HubInner) {
        let Some(rate) = inner.focus_rate else { return };

        // Queues for taps that no longer exist would count toward the minimum
        // forever; forget them.
        let live: std::collections::HashSet<u32> =
            inner.taps.keys().copied().collect();
        inner.focus_pending.retain(|id, _| live.contains(id));
        if inner.focus_pending.is_empty() {
            return;
        }

        let laggard_samples =
            (rate as usize * FOCUS_LAGGARD_MS as usize) / 1_000;
        let min = inner
            .focus_pending
            .values()
            .map(|q| q.len())
            .min()
            .unwrap_or(0);
        let max = inner
            .focus_pending
            .values()
            .map(|q| q.len())
            .max()
            .unwrap_or(0);
        let take = if min > 0 {
            min
        } else if max >= laggard_samples {
            // Only non-empty queues participate; the silent laggard is zeros.
            inner
                .focus_pending
                .values()
                .map(|q| q.len())
                .filter(|&n| n > 0)
                .min()
                .unwrap_or(0)
        } else {
            0
        };
        if take == 0 {
            return;
        }

        let mut mixed = vec![0.0f32; take];
        // Attribution for the "recording from …" surface: whoever carried the
        // most energy in this span.
        let mut loudest: Option<(f32, u32)> = None;
        for (id, queue) in inner.focus_pending.iter_mut() {
            if queue.is_empty() {
                continue;
            }
            let mut energy = 0.0f32;
            for slot in mixed.iter_mut().take(queue.len().min(take)) {
                // take() bounds the pops; a non-empty queue shorter than
                // `take` cannot happen when min > 0, and contributes what it
                // has on the laggard path.
                if let Some(s) = queue.pop_front() {
                    *slot += s;
                    energy += s * s;
                }
            }
            if loudest.is_none_or(|(e, _)| energy > e) {
                loudest = Some((energy, *id));
            }
        }

        let source_app = loudest
            .and_then(|(_, id)| inner.taps.get(&id))
            .map(|tap| tap.handle.bundle_id.clone());
        if let Some(tx) = &inner.focus_tx {
            let _ = tx.try_send(AudioChunk {
                samples: mixed,
                sample_rate_hz: rate,
                source_app,
                captured_at_ms: savi_core::event::now_ms(),
            }); // engine stalled → drop
        }
    }
}
