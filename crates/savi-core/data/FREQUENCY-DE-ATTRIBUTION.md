# frequency-de.txt — attribution

German word-frequency order (one surface form per line, most frequent first),
derived from:

- **FrequencyWords** by Hermit Dave,
  https://github.com/hermitdave/FrequencyWords — `content/2018/de/de_50k.txt`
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

## Already lowercase, unlike the lemma table

Upstream lowercases before counting, so this list needs none of the load-time
case folding the German form→lemma table does (see
`LEMMATIZATION-DE-ATTRIBUTION.md`). The two therefore meet on the same keys,
which is what the disambiguator requires: it scores a candidate lemma by the
best rank in its inflectional family, and a rank lookup that missed on case
would silently score every German noun as off-list.

## Who reads it

The same two consumers as the Spanish list, for the same reasons — see
`FREQUENCY-ES-ATTRIBUTION.md` for the full rationale:

- `savi-cloud`'s `frequency.rs` — Nation-style coverage bands.
- `savi-core`'s German analyzer — lemma disambiguation.
