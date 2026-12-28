# frequency-fr.txt — attribution

French word-frequency order (one surface form per line, most frequent first),
derived from:

- **FrequencyWords** by Hermit Dave,
  https://github.com/hermitdave/FrequencyWords — `content/2018/fr/fr_50k.txt`
- Built from the **OpenSubtitles 2018** corpus (http://opus.nlpl.eu/OpenSubtitles2018.php)
- **Licence: Creative Commons Attribution-ShareAlike 4.0 International
  (CC BY-SA 4.0)** (https://creativecommons.org/licenses/by-sa/4.0/) —
  attribution required; share-alike applies to redistributed adaptations.

## What was changed

The upstream file is `<word> <count>` pairs. Ours keeps the **top 20,000 lines
in their original order** and drops the count column — the identical derivation
applied to `frequency-es.txt`. No word was reordered, added, or edited, so the
frequency ordering is upstream's verbatim. As an adaptation of a CC BY-SA 4.0
database, this file carries the same licence.

## Who reads it

The same two consumers as the Spanish list, for the same reasons — see
`FREQUENCY-ES-ATTRIBUTION.md`, which carries the full rationale for the corpus
choice, for shipping surface forms rather than lemmas, and for why the file
lives in `savi-core` rather than `savi-cloud`:

- `savi-cloud`'s `frequency.rs` — Nation-style coverage bands.
- `savi-core`'s French analyzer — lemma disambiguation, when the vendored
  form→lemma dictionary maps one form to several lemmas and offers no ordering.

The two datasets are read together but never merged into a committed artifact;
`docs/data/third-party-data.md` explains why that boundary matters.
