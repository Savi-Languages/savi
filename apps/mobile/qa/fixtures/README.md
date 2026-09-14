The Anki collection packages are synthetic interoperability fixtures exported by
Anki 26.9's official Python backend. They contain one original QA note with rain
text, a fixture-only card with interval 21/reps 3, and no media. No personal
collection, AnkiWeb account or actual review history was used. Modern schema 18
and legacy schema 11 packages contain the same note/scheduling evidence; modern
packages also contain a compatibility placeholder that must never be read as
the collection. Regenerate with scripts/create-anki-evidence-fixtures.py using
an isolated Python environment with the official anki package installed.
