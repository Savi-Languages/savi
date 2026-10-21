"""Build public JP→JP shards from a pinned Japanese-edition Wiktextract JSONL.gz.

Usage: python3 scripts/build-japanese-definitions.py /path/ja-extract.jsonl.gz
Downloads are deliberately separate; the manifest records the exact input hash.
"""
import gzip
import hashlib
import json
from pathlib import Path
import re
import sys
import unicodedata

SHARDS = 64
SOURCE_URL = 'https://kaikki.org/dictionary/downloads/ja/ja-extract.jsonl.gz'

def normalize(value):
    return unicodedata.normalize('NFC', value.strip())

def shard_for(word):
    result = 0
    for character in word:
        result = (result * 31 + ord(character)) % SHARDS
    return result

def extract_entry(raw):
    if raw.get('lang_code') != 'ja':
        return {}
    word = normalize(raw.get('word', ''))
    if not word:
        return {}
    senses = []
    for sense in raw.get('senses', []):
        # Spelling/inflection pointers are not definitions. Written aliases of
        # substantive entries below provide the corresponding actual meanings.
        if sense.get('form_of') or sense.get('alt_of') or 'no-gloss' in sense.get('tags', []):
            continue
        glosses = [gloss.strip() for gloss in sense.get('glosses', []) if gloss.strip()]
        if glosses:
            senses.append(glosses)
    if not senses:
        return {}
    forms = {normalize(form['form']) for form in raw.get('forms', [])
             if isinstance(form.get('form'), str) and {'kanji', 'conclusive'}.intersection(form.get('tags', []))}
    result = {}
    for form in sorted(forms | {word}):
        if not form:
            continue
        selected = []
        for glosses in senses:
            # A gloss chain includes its ancestor senses. Check every label
            # before flattening so a child cannot escape its parent's spelling
            # restriction (e.g. 換える/替える must not leak into 変える).
            allowed = True
            for gloss in glosses:
                label = re.match(r'^[（(【]([^）)】]+)[）)】]', gloss)
                labelled_forms = {f for f in forms if label and f in re.split(r'[,、・\s]+', label[1])}
                if form != word and labelled_forms and form not in labelled_forms:
                    allowed = False
                    break
            if not allowed:
                continue
            for gloss in glosses:
                if gloss not in selected:
                    selected.append(gloss)
        if selected:
            result[form] = {'word': word, 'pos': raw.get('pos_title', ''), 'glosses': selected}
    return result

def build(source, output):
    buckets = [{} for _ in range(SHARDS)]
    with gzip.open(source, 'rt', encoding='utf-8') as stream:
        for line in stream:
            for form, entry in extract_entry(json.loads(line)).items():
                entries = buckets[shard_for(form)].setdefault(form, [])
                if entry not in entries:
                    entries.append(entry)
    output.mkdir(parents=True, exist_ok=True)
    shards = {}
    for index, data in enumerate(buckets):
        name = f'{index:02d}.bin'
        raw = json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
        packed = gzip.compress(raw, compresslevel=9, mtime=0)
        (output / name).write_bytes(packed)
        shards[name] = {'sha256': hashlib.sha256(packed).hexdigest(), 'bytes': len(packed), 'uncompressedBytes': len(raw)}
    manifest = {'version': 1, 'source': 'Japanese Wiktionary contributors via Kaikki / Wiktextract',
                'sourceUrl': SOURCE_URL, 'sourceSha256': hashlib.sha256(source.read_bytes()).hexdigest(),
                'license': 'CC BY-SA 4.0', 'licenseUrl': 'https://creativecommons.org/licenses/by-sa/4.0/',
                'forms': sum(map(len, buckets)), 'shards': shards}
    (output / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    print(f"{manifest['forms']:,} forms; {sum(s['bytes'] for s in shards.values()):,} compressed bytes")

if __name__ == '__main__':
    build(Path(sys.argv[1]), Path(__file__).resolve().parent.parent / 'packages/ui/src/assets/japanese-definitions')
