# lemmatization-es.txt — attribution

Spanish form→lemma table (`lemma<TAB>form`, UTF-8 BOM; upstream ships CRLF —
git normalizes to LF, and the parser accepts both), content-verbatim from:

- **Lemmatization Lists** by Michal Boleslav Měchura,
  https://github.com/michmech/lemmatization-lists
- **Licence: Open Database License (ODbL) v1.0**
  (http://opendatacommons.org/licenses/odbl/summary/) — attribution required;
  share-alike applies to modified redistributions of the database itself.
- Upstream sources per its README include OpenOffice Hunspell dictionaries,
  Multext East free lexicons, FreeLing morphological dictionaries, and SALDO.

Consumed by `savi-core`'s Spanish analyzer (`analyzer.rs::es`) as a read-only
lookup at runtime. If this file is ever modified (not just consumed), ODbL
share-alike obligations apply to the modified database.
