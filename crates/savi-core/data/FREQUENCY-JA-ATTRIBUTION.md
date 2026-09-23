# frequency-ja.txt — attribution

Japanese word-frequency order (one surface form per line, most frequent first),
derived from:

- **FrequencyWords** by Hermit Dave,
  https://github.com/hermitdave/FrequencyWords —
  `content/2018/ja/ja_full.txt` at commit
  `bd9e23103f0a7f89b4c604ecf8638e6f62ee0211`
- Built from the **OpenSubtitles 2018** corpus
  (http://opus.nlpl.eu/OpenSubtitles2018.php)
- **Licence: Creative Commons Attribution-ShareAlike 4.0 International
  (CC BY-SA 4.0)** (https://creativecommons.org/licenses/by-sa/4.0/) —
  attribution required; share-alike applies to redistributed adaptations.

## What was changed

The upstream file is `<word> <count>` pairs. Ours keeps the **top 20,000 lines
in their original order** and drops the count column. No word was reordered,
added or edited. As an adaptation of a CC BY-SA 4.0 database, this file carries
the same licence.

The committed file's SHA-256 is
`dbb79abdd591690b1a779a8533fd8dcbf557760f64f116069a91fa7255a05d8f`.

## Japanese tokenization boundary

This is the upstream `ja_full` list, not its `ja_ignored` list. It intentionally
preserves the source ranks, including punctuation and function-word entries.
At runtime Savi runs every line through the same IPADIC-backed analyzer used
for learner encounters. Punctuation, particles, auxiliaries, pronouns, proper
nouns and other non-reportable tokens therefore never enter the denominator.
Several surface forms can collapse onto one dictionary lemma; that lemma keeps
its earliest band.

OpenSubtitles data has a noisy rare-word tail, as every subtitle corpus does.
Savi reports the real post-filter band sizes and does not relabel the list as a
JLPT vocabulary syllabus. JLPT level remains a separate, useful property; it
does not answer this chart's question: how much of common televised dialogue
the learner has met.

## Who reads it

- `savi-cloud`'s `frequency.rs` builds the Stats coverage bands by reducing the
  list through the Japanese analyzer once per process.
- `savi-core`'s `WordValue` uses raw rank as its prior until the learner's own
  exposure history becomes stronger evidence.
