# lemmatization-fr.txt — attribution

French form→lemma table (`lemma<TAB>form`, UTF-8 BOM; upstream ships CRLF —
git normalizes to LF, and the parser accepts both), content-verbatim from:

- **Lemmatization Lists** by Michal Boleslav Měchura,
  https://github.com/michmech/lemmatization-lists — `lemmatization-fr.txt`
- **Licence: Open Database License (ODbL) v1.0**
  (http://opendatacommons.org/licenses/odbl/summary/) — attribution required;
  share-alike applies to modified redistributions of the database itself.
- Upstream sources per its README include OpenOffice Hunspell dictionaries,
  Multext East free lexicons, FreeLing morphological dictionaries, and SALDO.

224,002 form→lemma pairs. Consumed by `savi-core`'s French analyzer
(`analyzer.rs::fr`) as a read-only lookup at runtime. If this file is ever
modified (not just consumed), ODbL share-alike obligations apply to the
modified database — prefer an exceptions map in the analyzer, per
`docs/data/third-party-data.md`.

## Case

49 of the 224,002 lines contain an uppercase character (proper nouns), so the
table is consumed as-shipped, exactly like the Spanish one. Contrast the German
list, which capitalizes every noun and is therefore case-folded at load — see
`LEMMATIZATION-DE-ATTRIBUTION.md`.

## Elision is not in the table

French clitics elide (`l'homme`, `qu'il`, `j'ai`), and the dataset lists no
elided forms. The analyzer's tokenizer splits on non-alphabetic characters, so
the apostrophe already separates them: `l` and `j` are one character and fall to
the short-token noise rule, and `qu` is carried explicitly in the French
stopword list. No dataset change is needed, and none should be made.
