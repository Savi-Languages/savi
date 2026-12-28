# Third-party data — licences and shipping obligations

Savi vendors nine linguistic datasets. **Every one of them requires
attribution**, and none of that attribution is currently visible to a user.
That is fine while this is a two-person tool and not fine the day a build is
distributed — hence this page: one checklist, rather than nine attribution
files nobody re-reads.

Each file also carries its own `*-ATTRIBUTION.md` next to it, which stays the
authoritative record of provenance and of what was changed. This page is the
*obligations* view.

## Status

> **Partial coverage.** Desktop pack settings link to Lemmatization Lists
> and ODbL. Other datasets still need in-product attribution. Before
> any distributed build — a signed desktop bundle, a public web deploy, a
> published extension — the notices below must appear somewhere a user can
> reach (an About screen, a Settings → Licences page, or a bundled
> `THIRD-PARTY-NOTICES` file that the installer includes).

## Desktop word forms

Desktop Settings offers Spanish, French and German individually. Choosing
Download contacts GitHub for the selected [Lemmatization Lists revision](https://github.com/michmech/lemmatization-lists/tree/943c9d5f04ed714d9a76970fdb00437e94bb9afb).
GitHub sees the requested language and network address. No account or
learning data is sent. The desktop host verifies the size limit and SHA-256
after normalizing line endings, then caches the table under
`language-packs/` in app data, shared across sign-ins on this computer.
Existing users need a first download too. Until then, local word analysis
and ambient vocabulary for that language are unavailable. Cloud and
standalone daemon builds keep bundled tables. Japanese is unchanged.

When updating the data, update the pinned revision, sizes and digests in
`crates/savi-core/src/language_packs.rs` together with the vendored files.
Run the Desktop language packs CI commands to check both the installed
data and the desktop dependency graph.

## Reading dictionary addition

Reading includes [kanji JLPT levels](../../crates/savi-study/src/data/KANJI-LEVELS-ATTRIBUTION.md) extracted from David Luz Gouveia’s kanji-data, under the included MIT license. Only `jlpt_new` is retained; these unofficial levels come from Jonathan Waller’s resources. Reader settings expose attribution and a license link. They describe individual kanji, not an inferred JLPT level for a word.

## The datasets

| Data | Used by | Licence | What that requires |
| --- | --- | --- | --- |
| [`crates/savi-core/data/lemmatization-es.txt`](../../crates/savi-core/data/LEMMATIZATION-ES-ATTRIBUTION.md) | Spanish analyzer (form → lemma) | **ODbL v1.0** | Attribution; share-alike **only if the database itself is modified and redistributed**. We consume it verbatim, so share-alike is not triggered today. |
| [`crates/savi-core/data/frequency-es.txt`](../../crates/savi-core/data/FREQUENCY-ES-ATTRIBUTION.md) | Coverage-by-frequency-band chart; **Spanish lemma disambiguation** (0.25.0) | **CC BY-SA 4.0** | Attribution **and** share-alike. Our file is an adaptation (top 20k lines, count column dropped), so it carries CC BY-SA 4.0 itself and must be offered under the same terms if redistributed. |
| [`crates/savi-cloud/data/supersense-es.tsv`](../../crates/savi-cloud/data/SUPERSENSE-ES-ATTRIBUTION.md) | "Where your words come from" domains | **CC BY 3.0** (MCR Spanish WordNet, via OMW) + **WordNet 3.0 licence** (Princeton) | Attribution for both. The MCR half states CC BY 3.0 in its own header. The Princeton half is BSD-style and requires its copyright notice be retained. |
| [`crates/savi-core/data/lemmatization-fr.txt`](../../crates/savi-core/data/LEMMATIZATION-FR-ATTRIBUTION.md) | French analyzer (form → lemma), 0.47.0 | **ODbL v1.0** | Same as the Spanish table: attribution; share-alike dormant because we consume it verbatim. |
| [`crates/savi-core/data/lemmatization-de.txt`](../../crates/savi-core/data/LEMMATIZATION-DE-ATTRIBUTION.md) | German analyzer (form → lemma), 0.47.0 | **ODbL v1.0** | Attribution. **The file on disk stays verbatim**; German's noun capitalization is folded in memory at load, not written back — doing it on disk would make ours a *modified* database and trigger share-alike. |
| [`crates/savi-core/data/frequency-fr.txt`](../../crates/savi-core/data/FREQUENCY-FR-ATTRIBUTION.md) | Coverage bands; French lemma disambiguation, 0.47.0 | **CC BY-SA 4.0** | Attribution **and** share-alike — same adaptation as the Spanish list (top 20k lines, count column dropped), so the file carries CC BY-SA 4.0 itself. |
| [`crates/savi-core/data/frequency-de.txt`](../../crates/savi-core/data/FREQUENCY-DE-ATTRIBUTION.md) | Coverage bands; German lemma disambiguation, 0.47.0 | **CC BY-SA 4.0** | As above. |
| [`crates/savi-core/data/frequency-ja.txt`](../../crates/savi-core/data/FREQUENCY-JA-ATTRIBUTION.md) | Japanese coverage bands and word-value prior | **CC BY 2.5** | Attribution and an accurate modification notice. We preserve the Leeds source's 15,000 lemma rows and order, removing only metadata, rank and frequency columns. |
| [`crates/savi-cloud/data/supersense-fr.tsv`](../../crates/savi-cloud/data/SUPERSENSE-FR-ATTRIBUTION.md) | "Where your words come from" domains (French), 0.47.0 | **CeCILL-C** (WOLF, via OMW) + **WordNet 3.0 licence** (Princeton) | Attribution for both. **CeCILL-C is a new licence family here** — a French copyleft-for-components licence: modified versions of *the database* must stay CeCILL-C, but using it as an input to a separate work does not propagate. We do not modify it. |

There is deliberately **no German supersense map**: German has no wordnet in
OMW's `.tab` distribution, and the open alternative (OdeNet, CC BY-SA 4.0)
ships WN-LMF XML keyed on the Interlingual Index rather than WordNet 3.0
offsets. See `SUPERSENSE-FR-ATTRIBUTION.md`.

## Draft notice text

Ready to paste into an About/Licences surface. Keep the links live — a bare
name does not satisfy CC BY.

```
Savi includes the following third-party data:

• Lemmatization Lists — © Michal Boleslav Měchura
  https://github.com/michmech/lemmatization-lists
  Open Database License (ODbL) v1.0
  https://opendatacommons.org/licenses/odbl/1-0/

• FrequencyWords — © Hermit Dave, derived from the OpenSubtitles 2018 corpus
  https://github.com/hermitdave/FrequencyWords
  CC BY-SA 4.0 — https://creativecommons.org/licenses/by-sa/4.0/
  Modified: top 20,000 entries retained, frequency counts removed.
  This adaptation is distributed under CC BY-SA 4.0.

• University of Leeds Internet Japanese Corpus frequency list — Serge Sharoff
  https://web.archive.org/web/20230924010025id_/http://corpus.leeds.ac.uk/frqc/internet-jp.num
  CC BY 2.5 — https://creativecommons.org/licenses/by/2.5/
  Modified: metadata plus rank/frequency columns removed; all 15,000 lemma rows
  retained in source order.

• Multilingual Central Repository (MCR) Spanish WordNet, via the Open
  Multilingual Wordnet
  http://adimen.si.ehu.es/web/MCR/ — https://github.com/omwn/omw-data
  CC BY 3.0 — https://creativecommons.org/licenses/by/3.0/
  Modified: joined against WordNet 3.0 lexicographer files to yield one
  semantic domain per lemma.

• WOLF (Wordnet Libre du Français) — © Benoît Sagot, via the Open
  Multilingual Wordnet
  http://alpage.inria.fr/~sagot/wolf-en.html — https://github.com/omwn/omw-data
  CeCILL-C — https://cecill.info/licences/Licence_CeCILL-C_V1-en.html
  Modified: joined against WordNet 3.0 lexicographer files to yield one
  semantic domain per lemma.

• WordNet 3.0 — © 2006 Princeton University
  https://wordnet.princeton.edu/
  WordNet 3.0 License (BSD-style)
```

The Lemmatization Lists entry covers three languages (Spanish, French, German)
and FrequencyWords covers those same three languages. Japanese frequency data
has a separate Leeds notice and licence. One notice per project is enough, but
the *modification* statement must stay accurate for every file it covers.

## Notes for whoever ships this

- **CC BY-SA 4.0 on the frequency list is the one with teeth.** Attribution
  alone is not enough: our derived file must itself be offered under CC BY-SA
  4.0. That obligation attaches to *the data file*, not to Savi's source code —
  share-alike does not propagate into the Rust binary that reads it. Keeping the
  file a separate, clearly-licensed artifact (rather than, say, generating it
  into a `.rs`) is what keeps that boundary clean.
- **State the modifications.** CC BY and CC BY-SA both require indicating that
  changes were made; the draft above does, per file.
- **ODbL share-alike is dormant, and should stay that way.** If we ever *edit*
  the lemma table — say, to fix `bienes` → `bien` — the modified database must
  be published under ODbL. Prefer overriding in code (an exceptions map in the
  analyzer) to editing the vendored file, which keeps the obligation dormant.
- **The ODbL and CC BY-SA files are now read TOGETHER, and that is deliberately
  still not a derived database.** Since 0.25.0 the Spanish analyzer resolves
  ambiguous forms by consulting the frequency ranks
  (`analyzer::es::disambiguate`), so one lookup touches both datasets. No
  combined file is produced: the join happens in memory, at load, and nothing
  is written out or shipped. Had we instead precomputed the decisions into a
  committed table, that artifact would be an adaptation of *both* sources and
  would carry ODbL share-alike **and** CC BY-SA simultaneously. Resolving at
  runtime is what avoids that — the same reasoning as the bullet above, and the
  reason the disambiguator must not be "optimized" into a build step without a
  licence review.
- **Adding a language adds obligations.** French and German (0.47.0) each added
  a lemma table and a frequency list; French added a supersense map under a
  licence family — CeCILL-C — that no other file here uses. Japanese frequency
  support adds a separately licensed Leeds lemma list and its own attribution
  file.
- **Case folding belongs in the loader, not in the file.** German's form→lemma
  table capitalizes every noun, which the analyzer must fold to look anything
  up. Folding it on disk would make our copy a modified ODbL database and wake
  the share-alike obligation; folding it in memory at load costs one allocation
  and keeps the obligation dormant. The same instinct as the exceptions-map
  bullet above — transform in code, never in the vendored bytes.
