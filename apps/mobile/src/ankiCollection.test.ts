import { it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { unzipSync, zipSync } from "fflate";
import initSqlJs from "sql.js";
import { readAnkiCollection, boundedZstd } from "./ankiCollection";
import { matureTargets } from "@ui/lib/ankiKnowledgeSnapshot";
const modern = new Uint8Array(readFileSync("qa/fixtures/anki-modern.colpkg"));
const legacy = new Uint8Array(readFileSync("qa/fixtures/anki-legacy.colpkg"));
it(
  "reads official modern and legacy full exports identically without the " +
    "compatibility placeholder",
  async () => {
    const SQL = await initSqlJs(),
      copy = modern.slice();
    const a = readAnkiCollection(modern, SQL),
      b = readAnkiCollection(legacy, SQL);
    expect(a.notes).toEqual(b.notes);
    for (const { notes } of [a, b]) {
      expect(matureTargets(notes)).toEqual(["雨"]);
      expect(matureTargets(notes, 180)).toEqual([]);
    }
    expect(a.notes).toEqual([
      {
        fields: {
          Front: "<b>雨</b>が止んだ。",
          Back: "Original Savi QA evidence fixture. Never a personal review.",
        },
        cards: [{ ordinal: 0, intervalDays: 21, reps: 3, queue: 2 }],
      },
    ]);
    expect(a.observedAtMs).toBeGreaterThan(1700000000000);
    expect(modern).toEqual(copy);
  },
);
it("uses the stored cloze ordinal for a vocabulary preview", async () => {
  const SQL = await initSqlJs();
  const files = unzipSync(legacy);
  const db = new SQL.Database(files["collection.anki21"]);
  db.run("UPDATE notes SET flds = ?", ["{{c1::雨}}{{c2::学校}}\x1fword"]);
  db.run("UPDATE cards SET ord = 1, ivl = 180");
  files["collection.anki21"] = db.export();
  db.close();
  const { notes } = readAnkiCollection(zipSync(files), SQL);
  expect(matureTargets(notes)).toEqual(["学校"]);
  expect(matureTargets(notes, 180)).toEqual(["学校"]);
});

it(
  "rejects unknown format metadata rather than falling back to a dummy " +
    "collection",
  async () => {
    const SQL = await initSqlJs(),
      files = unzipSync(modern);
    files.meta = new Uint8Array([8, 99]);
    expect(() => readAnkiCollection(zipSync(files), SQL)).toThrow();
  },
);
it(
  "rejects incomplete scheduling instead of turning old cards into new " +
    "evidence",
  async () => {
    const SQL = await initSqlJs(),
      files = unzipSync(legacy),
      db = new SQL.Database(files["collection.anki21"]);
    db.run("ALTER TABLE cards DROP COLUMN reps");
    files["collection.anki21"] = db.export();
    db.close();
    expect(() => readAnkiCollection(zipSync(files), SQL)).toThrow(
      /scheduling|incomplete|column/i,
    );
  },
);
it(
  "decodes a bounded raw frame and rejects huge windows, truncated blocks " +
    "and concatenated frames",
  () => {
    const frame = new Uint8Array([
      0x28, 0xb5, 0x2f, 0xfd, 0x20, 3, 25, 0, 0, 97, 98, 99,
    ]);
    expect(boundedZstd(frame)).toEqual(new Uint8Array([97, 98, 99]));
    expect(() =>
      boundedZstd(new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0, 0xf8, 1, 0, 0])),
    ).toThrow(/window|limit/i);
    expect(() => boundedZstd(frame.slice(0, -1))).toThrow(/truncated/i);
    expect(() => boundedZstd(new Uint8Array([...frame, ...frame]))).toThrow(
      /frame/i,
    );
  },
);
it(
  "retains an old collection date when " + "an export file is copied today",
  async () => {
    const SQL = await initSqlJs(),
      files = unzipSync(legacy),
      db = new SQL.Database(files["collection.anki21"]);
    db.run(
      "UPDATE col SET mod=1700000000000; UPDATE notes SET mod=1700000000; " +
        "UPDATE cards SET mod=1700000000;",
    );
    files["collection.anki21"] = db.export();
    db.close();
    expect(readAnkiCollection(zipSync(files), SQL).observedAtMs).toBe(
      1700000000000,
    );
  },
);
