# Native Anki deck export

The native host prepares an `.apkg` deck locally and opens the OS share sheet.
This does not confirm an Anki import or return an Anki note ID. It never writes
Savi learning events or opens the user's Anki collection during tests.

The package uses the legacy SQLite deck format and a numbered JSON media map,
which remains supported by Anki's importer. Its filename is `Savi-card.apkg`,
never the collection-replacement names `collection.apkg` or `.colpkg`.

- [Anki package semantics](https://docs.ankiweb.net/exporting.html#packaged-decks)
- [Anki exporter source](https://github.com/ankitects/anki/blob/main/pylib/anki/exporting.py)
- [sql.js, MIT](https://github.com/sql-js/sql.js)
- [genanki, MIT](https://github.com/kerrickstaley/genanki)

`apps/mobile/scripts/create-anki-template.py` reproducibly creates the empty
SQLite template using genanki 0.13.1. The database contains no notes, cards or
review history. Runtime export uses bundled sql.js WebAssembly and fflate;
neither a computer daemon nor network service is needed for package assembly.

Card GUIDs derive from the account, source-card identity and deck. Re-exporting
an unchanged card does not duplicate it in Anki. The package contains a new
card with no invented scheduling history. Plain text is HTML-escaped and audio
is stored as package media. Share cancellation never implies a card was added.

Interop acceptance uses `verify-anki-package.py` with official `anki==26.9` in a
temporary collection: import produces one note/card, a second import preserves
one note/card, and repetitions remain zero. Native sharing and AnkiDroid visual
acceptance are recorded in the main QA report when completed.

Native acceptance: iOS Reader generated a three-second WAV in the package; the
same file passed official Anki import and repeat-import checks. Android's
explicit MIME handoff offered AnkiDroid 2.24.1, which confirmed one new note
imported. Android import/editor/card-preview screenshots and the iOS package
are retained under `.test-runtime/mobile-parity-evidence/` and `.test-runtime/`.
