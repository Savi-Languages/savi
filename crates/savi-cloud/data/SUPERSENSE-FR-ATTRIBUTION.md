# supersense-fr.tsv — attribution

French lemma → WordNet **supersense** (semantic domain), one `lemma<TAB>domain`
pair per line. A derived join of two upstream databases:

- **WOLF (Wordnet Libre du Français)** by Benoît Sagot, distributed by the Open
  Multilingual Wordnet as `wns/fra/wn-data-fra.tab`
  (https://github.com/omwn/omw-data, http://alpage.inria.fr/~sagot/wolf-en.html)
  — **Licence: CeCILL-C** (stated in the file's own header line),
  https://cecill.info/licences/Licence_CeCILL-C_V1-en.html. A French
  copyleft licence for *components*: attribution required, and modified
  versions of the database itself must be redistributed under CeCILL-C.
  Using it as an input to a separate work does not propagate the licence to
  that work.
- **Princeton WordNet 3.0** (https://wordnet.princeton.edu/) — **Licence: the
  WordNet 3.0 licence**, a permissive BSD-style grant requiring the copyright
  notice and this attribution to be retained.

## How it was built

`scripts/data/build-supersenses.mjs`, run offline; the output is committed and the
raw inputs are not. It joins each French lemma's synset id against that
synset's `lex_filenum` in English WordNet's `data.{noun,verb,adj,adv}` — which
*is* the supersense (WordNet's 45 lexicographer files).

```
node scripts/data/build-supersenses.mjs <wn30-dict-dir> <wn-data-fra.tab>
```

The language is derived from the `.tab` filename's ISO 639-3 code, which is also
the prefix OMW writes on every field — so one argument fixes both the field
filter and the output path. The same script regenerates `supersense-es.tsv`
byte-for-byte, which is how the parameterization was verified.

⚠️ **WordNet 3.0, not 3.1.** WOLF keys on 3.0 synset offsets and 3.1
renumbered them, so mixing the two yields confident, wrong domains rather than
an error.

## Choices baked into the output

Identical to the Spanish map — see `SUPERSENSE-ES-ATTRIBUTION.md` for the
reasoning behind each:

- **One domain per lemma** (the most frequent sense wins).
- **Single tokens only** (OMW's `_`-joined multiword lemmas are dropped).
- **Words only** (symbols and bare numerals filtered out).

## Coverage

35,022 lemmas, against Spanish's 58,001 — WOLF is the smaller wordnet, built
semi-automatically. It is barely behind where it counts, though: measured
against the commonest 3,000 French content words, **90%** of them have a
domain, versus 93% for Spanish. That is the expected shape — a smaller wordnet
still covers frequent vocabulary well — so do not read the gap as a general
quality ranking.

`supersense::tests::supersense_coverage_is_high_enough_to_trust` measures this
against the real French frequency list rather than assuming, and fails the
build below 85%.

## No German counterpart

German has no wordnet in OMW's `.tab` distribution. The one open German
wordnet, **OdeNet** (CC BY-SA 4.0), ships as WN-LMF XML linked through the
Interlingual Index rather than WordNet 3.0 synset offsets, so it needs a
different parser and a sourced ILI→PWN-3.0 mapping. German therefore ships
frequency bands but no domains chart; the chart renders only when the array is
non-empty, so its absence degrades cleanly.
