# frequency-ja.txt — attribution

Japanese lemma-frequency order (one dictionary-form lemma per line, most
frequent first), derived from the **University of Leeds Internet Japanese
Corpus** frequency list compiled by Serge Sharoff:

- Archived source:
  https://web.archive.org/web/20230924010025id_/http://corpus.leeds.ac.uk/frqc/internet-jp.num
- Source index and format notes:
  https://web.archive.org/web/20230924010025id_/http://corpus.leeds.ac.uk/list.html
- Corpus size: 253,071,774 tokens
- Tokenization, lemmatization and POS tagging: ChaSen
- Citation: Serge Sharoff (2006), “Creating General-Purpose Corpora Using
  Automated Search Engine Queries,” in *WaCky! Working Papers on the Web as
  Corpus*.
- Licence: **Creative Commons Attribution 2.5 (CC BY 2.5)**,
  https://creativecommons.org/licenses/by/2.5/

## What was changed

The archived source has four metadata lines followed by 15,000 rows in the
format `<rank> <instances-per-million> <lemma>`. Savi removes the four metadata
lines and the first two columns, preserving all 15,000 lemma rows in their
original order. No lemma was filtered, reordered, added or edited.

The archived source file's SHA-256 is
`d2911d7a3297b0a57893cb796cd15f3d8a2cea5208ed222b9f9fa6f14fed055b`.
The committed transformed file's SHA-256 is
`a13a4a582b5da1b0281575dd9ad54f6dedcc6af30446c8d6ad9210a8d69423bf`.

## Japanese tokenization boundary

The source is lemma-ranked rather than a list of subtitle surface fragments.
That matches Savi's IPADIC analyzer output for learner encounters: common verbs
such as `言う`, `思う`, `見る`, `する`, `食べる` and `行く` have direct ranks.
At runtime Savi still passes every line through the same reportability policy
used for encounters. Particles, auxiliaries, symbols, pronouns, proper nouns and
other non-reportable entries do not enter coverage denominators. If an entry
produces more than one reportable lemma, each keeps that source band; a lemma
seen again later keeps its earliest band.

This is a large web corpus, not a subtitle corpus or JLPT syllabus. Its register
mix can differ from an individual learner's shows, which is why the static rank
is a prior and the learner's own exposure history is allowed to override it.

## Who reads it

- `savi-cloud`'s `frequency.rs` builds Stats coverage bands by filtering the
  list through the Japanese analyzer once per process.
- `savi-core`'s `WordValue` uses raw lemma rank as its prior until the learner's
  own exposure history becomes stronger evidence.
