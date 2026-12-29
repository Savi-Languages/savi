/// How many SENTENCES one surface form keeps.
///
/// More than one because a word met in only ever one form — the common case
/// for anything but a verb — would otherwise be frozen on a single example
/// line forever, which is precisely where rotation is most wanted.
pub const MAX_LINES_PER_FORM: usize = 3;

/// How many encounter refs a card keeps in total, spent breadth-first across
/// forms. No separate cap on forms is needed: a breadth-first budget of 8 can
/// never hold more than 8 of them.
pub const MAX_FORM_REFS: usize = 8;

/// One encounter behind a card — what to PROMPT with, as opposed to the lemma
/// the card is keyed and scheduled by.
#[derive(
    Debug, Clone, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize,
)]
pub struct EncounterRef {
    /// The surface as captured: `mía`, not `mío`.
    pub surface: String,
    /// Provenance, verbatim from the encounter (`episode:<id>:line:<n>`,
    /// `ambient:Spotify`, …). Kept as the opaque string it is — deciding which
    /// sources address a retrievable line is the caller's business, not the
    /// scheduler's.
    pub source: Option<String>,
    /// When, so a caller can say "heard 3 days ago".
    pub at_ms: i64,
}

/// Indices into `variants`, breadth-first over FORMS: every form's newest
/// line, then every form's second-newest, and so on.
///
/// `offset` selects the starting FORM — not the starting position — so a
/// caller's day/user seed can rotate where the walk begins without breaking
/// the breadth-first guarantee. Rotating the flat slice instead would open
/// mid-form and show the same surface twice before ever reaching the third.
///
/// Storage order stays grouped by form (which is what `lemma_form.position`
/// means on disk); the interleave is a read-time view. Returns a permutation
/// of every index — empty in, empty out.
pub fn rotation_order(variants: &[EncounterRef], offset: u64) -> Vec<usize> {
    let groups =
        group_by_surface(variants.iter().enumerate(), |(_, v)| &v.surface);
    let width = groups.len();
    if width == 0 {
        return Vec::new();
    }
    let start = (offset % width as u64) as usize;
    let depth = groups.iter().map(Vec::len).max().unwrap_or(0);

    let mut order = Vec::with_capacity(variants.len());
    for rank in 0..depth {
        for k in 0..width {
            if let Some(&(i, _)) = groups[(start + k) % width].get(rank) {
                order.push(i);
            }
        }
    }
    order
}

/// Partition an iterator into runs sharing a surface, preserving both the
/// order the surfaces first appear and the order of items within each.
///
/// Linear scan rather than a map: a lemma holds at most [`MAX_FORM_REFS`]
/// refs, and hashing to save a handful of string compares would cost the
/// insertion order this relies on.
fn group_by_surface<T>(
    items: impl Iterator<Item = T>,
    surface_of: impl Fn(&T) -> &str,
) -> Vec<Vec<T>> {
    let mut groups: Vec<Vec<T>> = Vec::new();
    for item in items {
        match groups
            .iter_mut()
            .find(|g| surface_of(&g[0]) == surface_of(&item))
        {
            Some(g) => g.push(item),
            None => groups.push(vec![item]),
        }
    }
    groups
}

/// Add one encounter to a lemma's refs, keeping the storage invariants:
/// grouped by surface, the just-met surface's group first, newest line first
/// within a group, at most [`MAX_LINES_PER_FORM`] lines per surface.
///
/// Deduplication is on `(surface, source)` — the LINE — not on the surface
/// alone. A second slot exists precisely so a form can offer a second
/// sentence; meeting the same line again refreshes its instant instead.
pub(super) fn push_encounter(
    variants: &mut Vec<EncounterRef>,
    fresh: EncounterRef,
) {
    let mut group: Vec<EncounterRef> = Vec::with_capacity(MAX_LINES_PER_FORM);
    let mut rest: Vec<EncounterRef> = Vec::with_capacity(variants.len());
    for v in variants.drain(..) {
        if v.surface == fresh.surface {
            // The same line met again: drop the stale copy, the fresh one
            // goes to the front of the group below with the newer instant.
            if v.source != fresh.source {
                group.push(v);
            }
        } else {
            rest.push(v);
        }
    }
    group.insert(0, fresh);
    group.truncate(MAX_LINES_PER_FORM);
    variants.extend(group);
    variants.extend(rest);
    trim_to_budget(variants);
}

/// Spend [`MAX_FORM_REFS`] breadth-first across forms: drop a form's Nth line
/// before any form's (N−1)th.
///
/// Plain truncation would evict a whole rarely-met form to keep a third copy
/// of a common one, which is backwards — the rotation's primary axis is the
/// form, and a form with no line at all cannot be shown.
fn trim_to_budget(variants: &mut Vec<EncounterRef>) {
    if variants.len() <= MAX_FORM_REFS {
        return;
    }
    let groups = group_by_surface(variants.drain(..), |v| &v.surface);
    let mut keep = vec![0usize; groups.len()];
    let mut spent = 0;
    'budget: for rank in 0..MAX_LINES_PER_FORM {
        for (gi, g) in groups.iter().enumerate() {
            if g.len() > rank {
                keep[gi] = rank + 1;
                spent += 1;
                if spent == MAX_FORM_REFS {
                    break 'budget;
                }
            }
        }
    }
    // Rebuild grouped, not interleaved: storage order is what
    // `lemma_form.position` means on disk. The interleave is `rotation_order`.
    for (mut g, n) in groups.into_iter().zip(keep) {
        g.truncate(n);
        variants.extend(g);
    }
}
