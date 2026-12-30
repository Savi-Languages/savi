import type { SqlJsStatic, Database, SqlValue } from "sql.js";
import { unzipSync } from "fflate";
import { Decompress } from "fzstd";
import type { EvidenceNote } from "@ui/lib/ankiKnowledgeSnapshot";
const MAX_DATABASE = 64 * 1024 * 1024,
  MAX_WINDOW = 32 * 1024 * 1024,
  MAX_FIELDS = 20_000_000,
  MAX_ROWS = 50_000;
/**
 * Check the complete single-frame envelope before the decoder can allocate its
 * window.
 */
export function boundedZstd(input: Uint8Array): Uint8Array {
  if (input.length > MAX_DATABASE)
    throw Error("Anki compression exceeds the mobile size limit");
  let offset = 0;
  const read = (length: number) => {
    if (offset + length > input.length)
      throw Error("Truncated Anki compression frame");
    let value = 0;
    for (let i = 0; i < length; i++) value += input[offset++] * 2 ** (8 * i);
    if (!Number.isSafeInteger(value))
      throw Error("Anki compression size exceeds the mobile limit");
    return value;
  };
  if (read(4) !== 0xfd2fb528) throw Error("Unsupported Anki compression frame");
  const descriptor = read(1),
    single = (descriptor & 32) !== 0,
    sizeFlag = descriptor >> 6;
  if (descriptor & 8) throw Error("Unsupported Anki compression frame");
  let windowSize = 0;
  if (!single) {
    const wd = read(1);
    windowSize = 2 ** (10 + (wd >> 3)) * (1 + (wd & 7) / 8);
  }
  const dictLength = [0, 1, 2, 4][descriptor & 3];
  if (read(dictLength) !== 0)
    throw Error("Anki compression dictionaries are unsupported");
  const sizeLength = sizeFlag === 0 ? (single ? 1 : 0) : 2 ** sizeFlag;
  const contentSize = sizeLength
    ? read(sizeLength) + (sizeLength === 2 ? 256 : 0)
    : null;
  if (single) windowSize = contentSize!;
  if (
    windowSize > MAX_WINDOW ||
    (contentSize !== null && contentSize > MAX_DATABASE)
  )
    throw Error("Anki compression window or size exceeds the mobile limit");
  let last = false;
  while (!last) {
    const header = read(3),
      type = (header >> 1) & 3,
      size = header >> 3;
    last = (header & 1) !== 0;
    if (type === 3 || size > 131072)
      throw Error("Invalid Anki compression block");
    const length = type === 1 ? 1 : size;
    if (offset + length > input.length)
      throw Error("Truncated Anki compression block");
    offset += length;
  }
  if (descriptor & 4) read(4);
  if (offset !== input.length)
    throw Error("Multiple or trailing Anki compression frames are unsupported");
  let size = 0;
  const chunks: Uint8Array[] = [];
  const stream = new Decompress((chunk) => {
    size += chunk.length;
    if (size > MAX_DATABASE)
      throw Error("Anki database exceeds the 64 MB mobile limit");
    chunks.push(chunk.slice());
  });
  for (let i = 0; i < input.length; i += 65536)
    stream.push(input.subarray(i, i + 65536), i + 65536 >= input.length);
  if (contentSize !== null && size !== contentSize)
    throw Error("Incomplete Anki compression frame");
  const result = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    result.set(chunk, at);
    at += chunk.length;
  }
  return result;
}
const integer = (value: SqlValue, label: string) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    throw Error(`Anki returned incomplete ${label}`);
  return value;
};
const string = (value: SqlValue) => {
  if (typeof value !== "string")
    throw Error("Anki returned incomplete note fields");
  return value;
};
function rows(
  db: Database,
  sql: string,
  consume: (values: SqlValue[]) => void,
  limit = MAX_ROWS,
) {
  const statement = db.prepare(sql);
  let count = 0;
  try {
    while (statement.step()) {
      if (++count > limit)
        throw Error("Anki collection exceeds the 50,000-row mobile limit");
      consume(statement.get());
    }
  } finally {
    statement.free();
  }
}
/**
 * Only reads a detached in-memory database. No media extraction or Anki
 * mutation.
 */
export function readAnkiCollection(
  input: Uint8Array,
  SQL: SqlJsStatic,
): { notes: EvidenceNote[]; observedAtMs: number } {
  if (input.length > MAX_DATABASE)
    throw Error("Choose a collection export without media, under 64 MB");
  const accepted = new Set([
    "meta",
    "collection.anki2",
    "collection.anki21",
    "collection.anki21b",
  ]);
  let extracted = 0;
  const files = unzipSync(input, {
    filter: (file) => {
      if (!accepted.has(file.name)) return false;
      extracted += file.originalSize;
      if (extracted > MAX_DATABASE)
        throw Error("Anki database exceeds the mobile size limit");
      if (file.originalSize > (file.name === "meta" ? 1024 : MAX_DATABASE))
        throw Error("Anki database exceeds the mobile size limit");
      return true;
    },
  });
  let name: string;
  if (files.meta) {
    // PackageMetadata currently contains the single version enum. Fail closed
    // on newer formats.
    if (
      files.meta.length !== 2 ||
      files.meta[0] !== 8 ||
      ![1, 2, 3].includes(files.meta[1])
    )
      throw Error(
        "Unsupported Anki export version. Export with support for older " +
          "Anki versions.",
      );
    name = ["", "collection.anki2", "collection.anki21", "collection.anki21b"][
      files.meta[1]
    ];
  } else {
    if (files["collection.anki21b"])
      throw Error("Anki export metadata is missing");
    name = files["collection.anki21"]
      ? "collection.anki21"
      : "collection.anki2";
  }
  if (!files[name]) throw Error("The full Anki collection database is missing");
  const bytes = name.endsWith("21b") ? boundedZstd(files[name]) : files[name];
  if (new TextDecoder().decode(bytes.subarray(0, 16)) !== "SQLite format 3\0")
    throw Error("Invalid Anki collection database");
  const db = new SQL.Database(bytes);
  try {
    db.run("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
    const tables = new Set<string>();
    rows(db, "SELECT name FROM sqlite_master WHERE type='table'", (v) =>
      tables.add(string(v[0])),
    );
    for (const table of ["col", "notes", "cards"])
      if (!tables.has(table))
        throw Error("Anki collection has incomplete tables");
    let version = 0,
      observedAtMs = 0,
      models = "";
    rows(
      db,
      "SELECT ver, mod, models FROM col",
      (v) => {
        version = integer(v[0], "schema");
        observedAtMs = integer(v[1], "collection date");
        models = string(v[2]);
      },
      1,
    );
    if (![11, 18].includes(version))
      throw Error(
        "Unsupported Anki database schema. Export with support for older " +
          "Anki versions.",
      );
    if (observedAtMs <= 0) throw Error("Anki collection date is missing");
    const fields = new Map<number, string[]>();
    let fieldBytes = 0;
    const budget = (text: string) => {
      fieldBytes += new TextEncoder().encode(text).length;
      if (fieldBytes > MAX_FIELDS)
        throw Error("Anki note fields exceed the 20 MB mobile limit");
    };
    if (version === 18) {
      if (!tables.has("fields")) throw Error("Anki note fields are missing");
      rows(db, "SELECT ntid, ord, name FROM fields ORDER BY ntid, ord", (v) => {
        const id = integer(v[0], "note type"),
          ord = integer(v[1], "field order"),
          name = string(v[2]),
          names = fields.get(id) ?? [];
        if (ord !== names.length || names.includes(name))
          throw Error("Anki note fields are incomplete");
        budget(name);
        names.push(name);
        fields.set(id, names);
      });
    } else {
      budget(models);
      const decoded = JSON.parse(models);
      for (const [id, model] of Object.entries(decoded) as [
        string,
        { flds: { ord: number; name: string }[] },
      ][]) {
        if (!Number.isSafeInteger(Number(id)) || !Array.isArray(model.flds))
          throw Error("Anki note types are incomplete");
        const names: string[] = [];
        for (const field of [...model.flds].sort((a, b) => a.ord - b.ord)) {
          if (
            field.ord !== names.length ||
            typeof field.name !== "string" ||
            names.includes(field.name)
          )
            throw Error("Anki note fields are incomplete");
          names.push(field.name);
        }
        fields.set(Number(id), names);
      }
    }
    const notes = new Map<number, EvidenceNote>();
    rows(db, "SELECT id, mid, flds, mod FROM notes", (v) => {
      const id = integer(v[0], "note ID"),
        names = fields.get(integer(v[1], "note type")),
        raw = string(v[2]);
      budget(raw);
      const values = raw.split("\x1f");
      if (!names || names.length !== values.length)
        throw Error("Anki note fields are incomplete");
      observedAtMs = Math.max(observedAtMs, integer(v[3], "note date") * 1000);
      notes.set(id, {
        fields: Object.fromEntries(names.map((name, i) => [name, values[i]])),
        cards: [],
      });
    });
    rows(db, "SELECT nid, ivl, reps, queue, mod, ord FROM cards", (v) => {
      const note = notes.get(integer(v[0], "card note ID"));
      if (!note) throw Error("Anki scheduling references a missing note");
      const reps = integer(v[2], "card scheduling");
      const ordinal = integer(v[5], "card ordinal");
      if (reps < 0 || ordinal < 0)
        throw Error("Anki card scheduling is incomplete");
      note.cards.push({
        ordinal,
        intervalDays: integer(v[1], "card scheduling"),
        reps,
        queue: integer(v[3], "card scheduling"),
      });
      observedAtMs = Math.max(observedAtMs, integer(v[4], "card date") * 1000);
    });
    if (!Number.isSafeInteger(observedAtMs))
      throw Error("Anki collection date is invalid");
    return { notes: [...notes.values()], observedAtMs };
  } finally {
    db.close();
  }
}
