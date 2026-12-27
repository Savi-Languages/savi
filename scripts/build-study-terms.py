"""Build the optional episode word index from SAVI's bundled JMdict.

See packages/ui/src/assets/reading-dictionary/README.md for attribution.
This script uses only the public pack, never study records or subtitles.
"""

import gzip
import hashlib
import json
from pathlib import Path
import re


def study_terms(entries):
    for entry in entries:
        pos = entry["senses"][0]["pos"]
        if not any(
            tag.endswith(("Verb", "Adjective", "Adverb"))
            or tag in ("CommonNoun", "AdjectivalNoun", "Expression")
            for tag in pos
        ):
            continue
        for word in entry.get("kanji", []):
            if (
                2 <= len(word) <= 7
                and re.search("[一-龯]", word)
                and re.fullmatch("[一-龯々ぁ-んァ-ヶー]+", word)
            ):
                yield word


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    assets = root / "packages/ui/src/assets/reading-dictionary"
    source = (assets / "jmdict-v1.bin").read_bytes()
    info = json.loads((assets / "manifest.json").read_text(encoding="utf8"))
    if hashlib.sha256(source).hexdigest() != info["sha256"]:
        raise ValueError("Check the dictionary pack before rebuilding")
    data = json.loads(gzip.decompress(source))
    forms = sorted(set(study_terms(data["entries"])))
    payload = "\n".join(forms).encode("utf8")
    output = assets / "study-terms.bin"
    with output.open("wb") as raw:
        with gzip.GzipFile("", "wb", fileobj=raw, mtime=0) as out:
            out.write(payload)
    print(f"{len(forms):,} forms in {output.stat().st_size:,} bytes")
