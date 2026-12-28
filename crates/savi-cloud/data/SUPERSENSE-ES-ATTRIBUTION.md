# supersense-es.tsv — attribution

Spanish lemma → WordNet **supersense** (semantic domain), one `lemma<TAB>domain`
pair per line. A derived join of two upstream databases:

- **Multilingual Central Repository (MCR) Spanish WordNet**, distributed by the
  Open Multilingual Wordnet as `wn-data-spa.tab`
  (https://github.com/omwn/omw-data, http://adimen.si.ehu.es/web/MCR/)
  — **Licence: CC BY 3.0** (stated in the file's own header line), attribution
  required.
- **Princeton WordNet 3.0** (https://wordnet.princeton.edu/) — **Licence: the
  WordNet 3.0 licence**, a permissive BSD-style grant requiring the copyright
  notice and this attribution to be retained.

## How it was built

`scripts/data/build-supersenses.mjs`, run offline; the output is committed and the
16 MB of raw inputs are not. It joins each Spanish lemma's synset id against
that synset's `lex_filenum` in English WordNet's `data.{noun,verb,adj,adv}` —
which *is* the supersense (WordNet's 45 lexicographer files: `noun.food`,
`verb.motion`, `noun.person`, …).

```
node scripts/data/build-supersenses.mjs <wn30-dict-dir> <wn-data-spa.tab>
```

⚠️ **WordNet 3.0, not 3.1.** MCR's Spanish data keys on 3.0 synset offsets and
3.1 renumbered them, so mixing the two yields confident, wrong domains rather
than an error.

## Choices baked into the output

- **One domain per lemma.** A polysemous lemma belongs to several synsets and
  therefore several domains; the most frequent wins. That is an approximation —
  *banco* is both furniture and finance — but a distribution only reads if the
  parts sum to the whole.
- **Single tokens only.** OMW's multiword lemmas (`_`-joined) are dropped: the
  analyzer only ever emits single tokens, so they could never match.
- **Words only.** The dump carries symbols and bare numerals as "lemmas"
  (`!`, `0`); those are filtered out.

## Known limitation

The lemma keys are OMW's, not our analyzer's, so the two can disagree in
spelling — unlike `frequency-es.txt`, which is lemmatized at runtime by the
analyzer itself and therefore cannot mismatch. Measured coverage of the
commonest 3,000 content words is **93%** (was 88% before 0.47.0, when
`family_rank` stopped short-circuiting for citation forms and more surfaces
began resolving to the noun OMW actually lists), and
`supersense::tests::supersense_coverage_is_high_enough_to_trust` fails the
build below 88%.
