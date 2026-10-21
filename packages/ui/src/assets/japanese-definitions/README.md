# Japanese definitions for review cards

These gzip-compressed `.bin` shards contain public Japanese-language definitions
from **Japanese Wiktionary contributors**, extracted with Wiktextract and
published by [Kaikki](https://kaikki.org/jawiktionary/). The dataset and this
derivative are licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
See [Wiktionary's copyright policy](https://ja.wiktionary.org/wiki/Wiktionary:著作権).
Application code is separate from this licensed dictionary data. Each displayed
entry links to its source Wiktionary page (and contributor history) and license.

Input: https://kaikki.org/dictionary/downloads/ja/ja-extract.jsonl.gz, downloaded
21 October 2026. HTTP Last-Modified: 3 October 2026. Its exact SHA-256 is pinned
in `manifest.json`; regenerating from a later download is a deliberate data
update, not an implicit build step.

Changes from upstream: retain only `lang_code: ja` entries, headwords, parts of
speech, and definition glosses; omit example quotations, translations, audio,
etymologies, spelling-only pointers, and unrelated metadata. Index headwords
and explicitly tagged kanji/conclusive forms. For a written alias, omit senses
whose leading spelling label explicitly names other spellings, including
restrictions inherited from ancestor glosses. No readings are
used to merge homophones. No AI definitions or personal study data are included.

The 127,944 indexed forms occupy 6,417,795 compressed bytes across 64 deterministic
shards. A card loads only its shard after reveal when the setting is enabled.
The loader verifies size and SHA-256 before decoding and keeps at most eight
shards in memory. Assets are shipped in desktop/mobile bundles, so native lookup
does not query a third-party dictionary or require a backend deployment. Web
lookup needs its static app asset available; this does not install a new offline
web cache. Missing terms remain missing and never change the stored graded sense.

## Rebuild

Download the source above to an ignored location, verify its hash against the
manifest (unless deliberately updating the dataset), then run:

```sh
python3 scripts/build-japanese-definitions.py /path/to/ja-extract.jsonl.gz
python3 scripts/test-japanese-definitions.py
pnpm --filter @savi/ui test src/lib/japaneseDefinitions.test.ts
```

Commit the importer, manifest and all shards together. The opaque `.bin` suffix
prevents servers from applying Content-Encoding:gzip to already-compressed data.
All dictionary text is rendered as plain React text; upstream markup never runs.
