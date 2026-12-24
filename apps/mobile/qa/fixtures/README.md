The Anki collection packages are synthetic interoperability fixtures exported by
Anki 26.9's official Python backend. They contain one original QA note with rain
text, a fixture-only card with interval 21/reps 3, and no media. No personal
collection, AnkiWeb account or actual review history was used. Modern schema 18
and legacy schema 11 packages contain the same note/scheduling evidence; modern
packages also contain a compatibility placeholder that must never be read as
the collection. Regenerate with scripts/create-anki-evidence-fixtures.py using
an isolated Python environment with the official anki package installed.

## Japanese speech

`../../public/qa-speech-ja.m4a` is an original, synthetic QA recording:
「雨が止んだので、私は公園をゆっくり歩きました。」
It contains no personal listening or learning history. Generated locally with
macOS Kyoko at rate 190, then encoded to mono 16 kHz AAC at 48 kbps with FFmpeg.
Duration 3.716 seconds, 24,654 bytes. SHA256:
`17f1816d9613f07944b6859b37b5bf33764478d07f38f71c93f7ba5a08fd5eab`.
QA-only public assets are excluded from normal builds.
