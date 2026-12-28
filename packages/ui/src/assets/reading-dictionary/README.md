# Offline Japanese dictionary

`jmdict-v1.bin` is a gzip-compressed, derived JMdict English dictionary. It contains only public dictionary entries, written forms, readings, parts of speech and glosses. It contains no account data, recordings, RTK stories, private notes, translations from a provider, or learning history.

Copyright James William BREEN and The Electronic Dictionary Research and Development Group. The dictionary data and this derived data file are distributed under [Creative Commons Attribution-ShareAlike 4.0](https://creativecommons.org/licenses/by-sa/4.0/). See [EDRDG's licence statement](https://www.edrdg.org/edrdg/licence.html) and [JMdict documentation](https://www.edrdg.org/jmdict/j_jmdict.html). The application code is separate from this licensed dataset.

Source: the repository's pinned `jmdict` Rust crate, version 2.0.0 in Cargo.lock, with English translations and uncommon vocabulary. The exporter preserves Savi's ranked lookup order and function-word definitions, deduplicates identical entries, and indexes each written form. It does not copy Ondoku's database. Generation records the compressed and decompressed sizes and SHA-256 hash in `manifest.json`.

## Update procedure

Review upstream JMdict/crate updates during reading releases. After deliberately updating the pinned dependency when appropriate, run from the repository root:

```sh
python3 scripts/data/build-reading-dictionary.py
pnpm --filter @savi/ui test src/lib/readingLexicon.test.ts src/lib/readingExpression.test.ts
pnpm --filter @savi/web exec playwright test reading-offline-lexicon.spec.ts
```

Commit the exporter, pack and manifest together. Do not edit only the hash. The pack uses an opaque `.bin` extension because Vite serves `.gz` files with Content-Encoding:gzip, which would transparently decompress the response before compressed-byte integrity verification. Vite's `?url` import emits a fingerprinted asset even when a host disables `publicDir`.

Installation checks the download size and SHA-256. The worker saves the compressed original in IndexedDB and builds a compressed index grouped by the first Unicode code point of each form. A cold lookup reads one small page, with all its meanings and their original ranking. Existing installations build the index locally after opening the original pack. If the index is damaged or the device cannot store it, the worker can still use the verified original.

A successful installation atomically replaces older packs. Removing the dictionary clears its original and index together. Cancelling an installation stops the worker. Online lookup remains available during the download.

The pack covers dictionary definitions and expression matching. Kanji/RTK details, pitch/frequency metadata and AI explanations continue through their existing Savi services. Only explicitly labelled community RTK stories are rendered; personal stories remain excluded.

## Episode suggestions

Run `python3 scripts/data/build-study-terms.py` after regenerating the pack.
The optional `study-terms.bin` index contains sorted written forms of
dictionary entries with kanji, restricted to two through seven characters
and selected parts of speech. It is derived from the same JMdict pack
and carries the same EDRDG copyright and CC BY-SA 4.0 licence above.
Suggestions load this smaller index on demand to check rare words without
downloading definitions or sending captions to a vocabulary service.
