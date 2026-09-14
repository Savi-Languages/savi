# Offline Japanese dictionary

`jmdict-v1.bin` is a gzip-compressed, derived JMdict English dictionary. It contains only public dictionary entries, written forms, readings, parts of speech and glosses. It contains no account data, recordings, RTK stories, private notes, translations from a provider, or learning history.

Copyright James William BREEN and The Electronic Dictionary Research and Development Group. The dictionary data and this derived data file are distributed under [Creative Commons Attribution-ShareAlike 4.0](https://creativecommons.org/licenses/by-sa/4.0/). See [EDRDG's licence statement](https://www.edrdg.org/edrdg/licence.html) and [JMdict documentation](https://www.edrdg.org/jmdict/j_jmdict.html). The application code is separate from this licensed dataset.

Source: the repository's pinned `jmdict` Rust crate, version 2.0.0 in Cargo.lock, with English translations and uncommon vocabulary. The exporter preserves Savi's ranked lookup order and function-word definitions, deduplicates identical entries, and indexes each written form. It does not copy Ondoku's database. Generation records the compressed and decompressed sizes and SHA-256 hash in `manifest.json`.

## Update procedure

Review upstream JMdict/crate updates during reading releases. After deliberately updating the pinned dependency when appropriate, run from the repository root:

```sh
python3 scripts/build-reading-dictionary.py
pnpm --filter @savi/ui test src/lib/readingLexicon.test.ts src/lib/readingExpression.test.ts
pnpm --filter @savi/web exec playwright test reading-offline-lexicon.spec.ts
```

Commit the exporter, pack and manifest together. Do not edit only the hash. The pack uses an opaque `.bin` extension because Vite serves `.gz` files with Content-Encoding:gzip, which would transparently decompress the response before compressed-byte integrity verification. Vite's `?url` import emits a fingerprinted asset even when a host disables `publicDir`.

The optional installation validates size and SHA-256 before a worker decompresses and indexes the data. IndexedDB stores the compressed public pack under its content hash. A successful install atomically replaces older packs. A version change requires installing the new pack; personal study caches are separate and remain intact. Cancel terminates the worker/download. Lookups during download fall back to the existing dictionary service. Unavailable storage, incomplete downloads and verification failures remain visible and retryable.

The pack covers dictionary definitions and expression matching. Kanji/RTK details, pitch/frequency metadata and AI explanations continue through their existing Savi services. Only explicitly labelled community RTK stories are rendered; personal stories remain excluded.
