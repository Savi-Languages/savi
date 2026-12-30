"""Check the desktop vocabulary export with a synthetic, synced collection."""

import pathlib
import sqlite3
import subprocess
import sys
import tempfile
import unittest


class AnkiTargets(unittest.TestCase):
    def test_uses_each_cloze_schedule_and_preserves_the_source(self):
        script = pathlib.Path(__file__).with_name("anki-targets.py").resolve()
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder)
            source = root / "synthetic.anki2"
            db = sqlite3.connect(source)
            try:
                db.executescript("""
                    CREATE TABLE col(mod, ls);
                    INSERT INTO col VALUES(1735689600000, 1735689600000);
                    CREATE TABLE fields(ntid, ord, name);
                    INSERT INTO fields VALUES(1, 0, 'Text');
                    CREATE TABLE notes(id, mid, flds, usn);
                    INSERT INTO notes VALUES
                      (1, 1, '{{c1::雨}}と{{c2::学校}}と{{c3::仕事}}', 1),
                      (2, 1, '<b>時間</b>', 1);
                    CREATE TABLE cards(nid, ord, ivl, queue, type, reps, usn);
                    INSERT INTO cards VALUES
                      (1, 0, 180, 2, 2, 4, 1),
                      (1, 1, 21, 2, 2, 2, 1),
                      (1, 2, 300, -1, 2, 8, 1),
                      (2, 0, 90, 2, 2, 3, 1);
                """)
            finally:
                db.close()
            before = source.read_bytes()
            output = root / "word lists"
            result = subprocess.run(
                [sys.executable, script, source, output],
                cwd=root,
                capture_output=True,
                timeout=40,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(source.read_bytes(), before)
            for days, words in [(21, ["雨", "時間", "学校"]), (180, ["雨"])]:
                path = output / f"Anki-{days}d.txt"
                self.assertEqual(path.read_text("utf8").splitlines(), words)


if __name__ == "__main__":
    unittest.main()
