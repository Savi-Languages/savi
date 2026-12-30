"""Export known-word candidates from a local synced Anki snapshot, read only."""
import argparse
import datetime
import json
import pathlib
import sqlite3
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("collection", type=pathlib.Path)
parser.add_argument("destination", type=pathlib.Path)
args = parser.parse_args()
source = args.collection.resolve().as_uri() + "?mode=ro"
db = sqlite3.connect(source, uri=True)
db.execute("PRAGMA query_only=ON")
db.execute("BEGIN")
modified, synced = db.execute("SELECT mod, ls FROM col").fetchone()
print("Last sync (UTC)", datetime.datetime.fromtimestamp(
    synced / 1000, datetime.timezone.utc))
if modified != synced or any(db.execute(
        "SELECT 1 FROM cards WHERE usn=-1 UNION ALL "
        "SELECT 1 FROM notes WHERE usn=-1 LIMIT 1")):
    raise SystemExit("Local edits since the last sync. Sync Anki and retry.")
fields = {}
for mid, name in db.execute("SELECT ntid, name FROM fields ORDER BY ntid, ord"):
    fields.setdefault(mid, []).append(name)
notes = {}
for nid, mid, values, ordinal, interval in db.execute(
        "SELECT n.id, n.mid, n.flds, c.ord, c.ivl FROM notes n "
        "JOIN cards c ON n.id=c.nid WHERE c.queue=2 AND c.type=2 "
        "AND c.ivl>=21 AND c.reps>0 ORDER BY n.id, c.ord"):
    if nid not in notes:
        parts = values.split("\x1f")
        notes[nid] = {
            "fields": dict(zip(fields[mid], parts, strict=True)),
            "cards": [],
        }
    notes[nid]["cards"].append({
        "ordinal": ordinal, "reps": 1, "intervalDays": interval, "queue": 2,
    })
db.close()
# Use the Android client's exact extraction rules. Never write note bodies.
root = pathlib.Path(__file__).resolve().parents[2]
result = subprocess.run([
    "node", "--experimental-strip-types", "--input-type=module", "-e",
    """import {matureTargets} from
       './packages/ui/src/lib/ankiKnowledgeSnapshot.ts';
       import {readFileSync} from 'node:fs';
       const notes=JSON.parse(readFileSync(0,'utf8'));
       console.log(JSON.stringify([21,180].map(n=>matureTargets(notes,n))));"""
], input=json.dumps(list(notes.values())).encode(), cwd=root,
    capture_output=True, check=True)
args.destination.mkdir(exist_ok=True, parents=True)
for days, words in zip((21, 180), json.loads(result.stdout)):
    filename = args.destination / f"Anki-{days}d.txt"
    filename.write_text("\n".join(words) + "\n", encoding="utf8")
    print(days, "days:", len(words), "unique Japanese targets")
