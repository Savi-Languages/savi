"""Rebuild the distributable public JMdict pack from the pinned Rust dictionary."""
import gzip
import hashlib
import json
import pathlib
import subprocess

root = pathlib.Path(__file__).resolve().parent.parent
out = root / "packages/ui/src/assets/reading-dictionary"
out.mkdir(parents=True, exist_ok=True)
raw = subprocess.check_output([
    "cargo", "run", "--quiet", "--locked", "-p", "savi-study", "--example", "export-reading-dictionary"
], cwd=root)
payload = json.loads(raw)
packed = gzip.compress(raw, compresslevel=9, mtime=0)
(out / "jmdict-v1.bin").write_bytes(packed)
(out / "manifest.json").write_text(json.dumps({
    "version": 1, "compression": "gzip", "sha256": hashlib.sha256(packed).hexdigest(),
    "bytes": len(packed), "uncompressedBytes": len(raw),
    "entries": len(payload["entries"]), "forms": len(payload["forms"]),
    "source": payload["source"], "license": payload["license"],
}, indent=2) + "\n")
print(f'{len(payload["entries"]):,} entries; {len(payload["forms"]):,} forms; {len(packed):,} compressed bytes')
