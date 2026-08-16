# lemmatization-de.txt — attribution

German form→lemma table (`lemma<TAB>form`, UTF-8 BOM; upstream ships CRLF —
git normalizes to LF, and the parser accepts both), content-verbatim from:

- **Lemmatization Lists** by Michal Boleslav Měchura,
  https://github.com/michmech/lemmatization-lists — `lemmatization-de.txt`
- **Licence: Open Database License (ODbL) v1.0**
  (http://opendatacommons.org/licenses/odbl/summary/) — attribution required;
  share-alike applies to modified redistributions of the database itself.
- Upstream sources per its README include OpenOffice Hunspell dictionaries,
  Multext East free lexicons, FreeLing morphological dictionaries, and SALDO.

358,473 form→lemma pairs. Consumed by `savi-core`'s German analyzer
(`analyzer.rs::de`) as a read-only lookup at runtime. If this file is ever
modified (not just consumed), ODbL share-alike obligations apply to the
modified database.

## Case-folded at LOAD, not on disk

**80,061 of the 358,473 lines contain an uppercase character** — German
capitalizes every noun, so roughly a fifth of the table is `Aal<TAB>Aale`
rather than `aal<TAB>aale`. Savi's analyzers lowercase a surface before looking
it up (lemmas are database keys, and an encounter arriving from ambient ASR is
not reliably cased), so consuming this table as-shipped would miss every noun.

The **file stays byte-verbatim** and the fold happens in memory at load
(`analyzer::dict_backed`, `fold_case`). That is deliberate: lowercasing the file
on disk would make it a *modified* database and trigger ODbL share-alike, for a
transformation the loader does for free. Spanish (5 uppercase lines) and French
(49) are consumed unfolded.

Folding merges some pairs that were distinct in the source — `Sie`/`sie`,
`Arm`/`arm`, `Weg`/`weg`. Those become ordinary ambiguous forms and are resolved
by the same frequency-ranked disambiguator that resolves Spanish's 5,877
multi-lemma forms; no special case exists or is needed.

## What this table does not cover

- **Compounds.** `Haustürschlüssel` is not an entry and never will be — German
  compounds are productive. Unknown compounds fall through to the lowercased
  surface as their own lemma, which is honest (the learner did meet that word)
  but means a compound and its parts are tracked separately.
- **Separable verbs.** `macht … auf` cannot be rejoined without a parser; the
  particle is filtered as a function word and the finite verb lemmatizes to
  `machen` rather than `aufmachen`.

Both are accepted limitations of a dictionary-only analyzer, documented here so
a future reader does not mistake them for bugs. Fixing either needs a real
morphological analyzer (the Japanese path's lindera equivalent), not a bigger
word list.
