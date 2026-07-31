# Third-party data — licences and shipping obligations

Savi vendors four linguistic datasets. **Every one of them requires
attribution**, and none of that attribution is currently visible to a user.
That is fine while this is a two-person tool and not fine the day a build is
distributed — hence this page: one checklist, rather than four attribution
files nobody re-reads.

Each file also carries its own `*-ATTRIBUTION.md` next to it, which stays the
authoritative record of provenance and of what was changed. This page is the
*obligations* view.

## Status

> ⚠️ **Not yet surfaced in-product.** Attribution exists only in the repo. Before
> any distributed build — a signed desktop bundle, a public web deploy, a
> published extension — the notices below must appear somewhere a user can
> reach (an About screen, a Settings → Licences page, or a bundled
> `THIRD-PARTY-NOTICES` file that the installer includes).

## The datasets

| Data | Used by | Licence | What that requires |
| --- | --- | --- | --- |
| [`crates/savi-core/data/lemmatization-es.txt`](../crates/savi-core/data/LEMMATIZATION-ES-ATTRIBUTION.md) | Spanish analyzer (form → lemma) | **ODbL v1.0** | Attribution; share-alike **only if the database itself is modified and redistributed**. We consume it verbatim, so share-alike is not triggered today. |
| [`crates/savi-core/data/frequency-es.txt`](../crates/savi-core/data/FREQUENCY-ES-ATTRIBUTION.md) | Coverage-by-frequency-band chart; **Spanish lemma disambiguation** (0.25.0) | **CC BY-SA 4.0** | Attribution **and** share-alike. Our file is an adaptation (top 20k lines, count column dropped), so it carries CC BY-SA 4.0 itself and must be offered under the same terms if redistributed. |
| [`crates/savi-cloud/data/supersense-es.tsv`](../crates/savi-cloud/data/SUPERSENSE-ES-ATTRIBUTION.md) | "Where your words come from" domains | **CC BY 3.0** (MCR Spanish WordNet, via OMW) + **WordNet 3.0 licence** (Princeton) | Attribution for both. The MCR half states CC BY 3.0 in its own header. The Princeton half is BSD-style and requires its copyright notice be retained. |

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

• Multilingual Central Repository (MCR) Spanish WordNet, via the Open
  Multilingual Wordnet
  http://adimen.si.ehu.es/web/MCR/ — https://github.com/omwn/omw-data
  CC BY 3.0 — https://creativecommons.org/licenses/by/3.0/
  Modified: joined against WordNet 3.0 lexicographer files to yield one
  semantic domain per lemma.

• WordNet 3.0 — © 2006 Princeton University
  https://wordnet.princeton.edu/
  WordNet 3.0 License (BSD-style)
```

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
- **Adding a language adds obligations.** Japanese will need its own analyzer
  data and, if the coverage chart follows, its own frequency source. Add a row
  here in the same commit that vendors the file.
