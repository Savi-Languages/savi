# frequency-es.txt — attribution

Spanish word-frequency order (one surface form per line, most frequent first),
derived from:

- **FrequencyWords** by Hermit Dave,
  https://github.com/hermitdave/FrequencyWords — `content/2018/es/es_50k.txt`
- Built from the **OpenSubtitles 2018** corpus (http://opus.nlpl.eu/OpenSubtitles2018.php)
- **Licence: Creative Commons Attribution-ShareAlike 4.0 International
  (CC BY-SA 4.0)** (https://creativecommons.org/licenses/by-sa/4.0/) —
  attribution required; share-alike applies to redistributed adaptations.

## What was changed

The upstream file is `<word> <count>` pairs. Ours keeps the **top 20,000 lines
in their original order** and drops the count column — rank is all the band
computation needs, and the counts would triple the file for no gain. No word
was reordered, added, or edited, so the frequency ordering is upstream's
verbatim. As an adaptation of a CC BY-SA 4.0 database, this file carries the
same licence.

## Why a subtitle corpus

It matches what Savi users actually meet: the vocabulary of televised dialogue,
not of newspapers or Wikipedia. A show-derived frequency list is the right
denominator for "how much of what you watch do you know".

## Who reads it

Two consumers, both in-repo:

- `savi-cloud`'s `frequency.rs` — Nation-style coverage bands (its original
  and main purpose).
- `savi-core`'s Spanish analyzer — **lemma disambiguation** (added 0.25.0).
  The vendored form→lemma dictionary maps 5,877 forms to more than one lemma
  and offers no ordering; frequency picks the right one. This is why the file
  lives in `savi-core` rather than `savi-cloud`: a second copy could drift from
  the first, and a lemmatizer disagreeing with the band denominator is the
  exact mismatch the runtime-lemmatization design below exists to prevent.

Note that the two datasets are read together but never merged into a committed
artifact — see `docs/data/third-party-data.md` for why that boundary matters.

## Why surface forms, not lemmas

They are lemmatized at **runtime** by savi-core's own Spanish analyzer — the
same code that lemmatizes the user's encounters — rather than pre-reduced into
a committed lemma list. That guarantees the two sides use identical keys by
construction, so an improvement to the lemma dictionary re-derives the bands
automatically instead of leaving a stale build artifact to drift out of sync.

## Rejected alternatives

- **SUBTLEX-ESP** — restrictive licence.
- **Davies' Corpus del Español** frequency lists — commercial licence; cannot
  ship.
- **`wordfreq`** (Python) — a runtime dependency in the wrong language for a
  Rust service.
