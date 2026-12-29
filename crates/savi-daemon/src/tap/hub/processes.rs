use super::*;

impl TapHub {
    /// Diff the wanted process set (mode-filtered) against live taps.
    pub(super) fn rescan_taps(&self, inner: &mut HubInner) {
        let wanted: Vec<ProcessHandle> = match inner.mode {
            Mode::Ambient if !inner.ambient_enabled => Vec::new(),
            Mode::Ambient => (self.enumerator)(),
            Mode::Focused { prefixes } => {
                let all = (self.enumerator)();
                let matched: Vec<ProcessHandle> = all
                    .iter()
                    .filter(|h| matches_browser_bundle(&h.bundle_id, prefixes))
                    .cloned()
                    .collect();
                // Matching NOTHING is the quietest possible failure and the
                // most expensive: the capture reports itself as recording, the
                // extension shows "capturing", segments are announced, and
                // every one of their files stays zero bytes — which surfaces
                // much later as ffmpeg calling them corrupt. Say it here, where
                // the answer is, and say what was compared so the two ways it
                // can happen are told apart: nothing browser-like was
                // enumerated at all, or something was and the names did not
                // match.
                if matched.is_empty() && !inner.focus_empty_said {
                    inner.focus_empty_said = true;
                    let seen: Vec<&str> =
                        all.iter().map(|h| h.bundle_id.as_str()).collect();
                    eprintln!(
                        "savi: capture tap matched NO process — nothing will \
                         be recorded.\n  \
                         looked for: {prefixes:?}\n  \
                         audio processes seen: {}",
                        if seen.is_empty() {
                            "(none)".to_string()
                        } else {
                            seen.join(", ")
                        },
                    );
                }
                if !matched.is_empty() {
                    inner.focus_empty_said = false;
                }
                matched
            }
        };
        let wanted_ids: std::collections::HashSet<u32> =
            wanted.iter().map(|h| h.id).collect();
        inner.taps.retain(|id, tap| {
            let keep = wanted_ids.contains(id);
            if !keep {
                tap.source.stop();
            }
            keep
        });
        for handle in wanted {
            if inner.taps.contains_key(&handle.id) {
                continue;
            }
            match (self.spawner)(&handle)
                .and_then(|mut s| s.start().map(|()| s))
            {
                Ok(source) => {
                    inner.taps.insert(handle.id, LiveTap { handle, source });
                }
                Err(e) => eprintln!(
                    "savi: tap spawn failed for {}: {e}",
                    handle.bundle_id
                ),
            }
        }
    }
}
