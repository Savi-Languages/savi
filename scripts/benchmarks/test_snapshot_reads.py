"""Synthetic snapshot regression, no database or driver required."""
import json
import runpy
import unittest
from pathlib import Path


class SnapshotTest(unittest.TestCase):
    def test_scene_lapses(self):
        here = Path(__file__).parent
        script = here / "benchmark-snapshot-reads.py"
        bench = runpy.run_path(str(script))
        queries = json.loads(
            (here / "snapshot-baseline-queries.json").read_text()
        )
        self.assertIn("projection_version=7", script.read_text())
        self.assertIn("FROM lemma_scene_lapse", queries[6])
        fields = {"s_lemma": ["a"], "l_lemma": ["a"], "l_scene_id": [1]}
        baseline = [[("a",)], [], [], [], [], [("a", 1)]]
        digest = bench["snapshot_hash"]
        cursor = [(1, 1, 10)]
        expected = digest(cursor, baseline)
        self.assertEqual(expected, digest(cursor, bench["unpack"](fields)))
        fields["l_scene_id"] = [2]
        self.assertNotEqual(expected, digest(cursor, bench["unpack"](fields)))


if __name__ == "__main__":
    unittest.main()
