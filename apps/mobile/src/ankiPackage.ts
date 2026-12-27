import type { SqlJsStatic } from "sql.js";
import { zipSync, strToU8 } from "fflate";
import type { AnkiFileCard } from "../../../packages/ui/src/lib/ankiFileExport";
const MODEL = 1984700620,
  TEMPLATE_DECK = 1984700621;
const escape = (s: string) =>
  s
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "\uFFFD")
    .replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c]!,
    )
    .replace(/\r?\n/g, "<br>");
async function digest(s: string, algorithm = "SHA-256") {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest(algorithm, new TextEncoder().encode(s)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
/** Legacy deck package, never collection.apkg/colpkg: importing adds notes.
 * Stable GUIDs make repeated exports idempotent in Anki. No Savi review history
 * is represented as Anki scheduling; every exported card is new. */
export async function createAnkiPackage(
  card: AnkiFileCard,
  SQL: SqlJsStatic,
  template: Uint8Array,
  owner: string,
) {
  if (!card.front.trim() || !card.deck.trim())
    throw Error("Choose a card front and deck name.");
  if (
    card.front.length + card.back.length + (card.reading?.length ?? 0) >
    200000
  )
    throw Error("This card is too large to export.");
  if (card.audioBase64 && card.audioBase64.length > 12_000_000)
    throw Error("Choose a shorter audio clip.");
  const deckId =
    parseInt((await digest(card.deck.trim())).slice(0, 12), 16) + 1;
  const identity = await digest(
    JSON.stringify([owner, card.key, card.deck.trim()]),
  );
  const noteId = parseInt(identity.slice(0, 12), 16) + 1,
    now = Math.floor(Date.now() / 1000);
  const files: Record<string, Uint8Array> = {},
    media: Record<string, string> = {};
  let audio = "";
  if (card.audioBase64) {
    const binary = atob(card.audioBase64),
      bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const name =
      "savi-" + (await digest(card.audioBase64)).slice(0, 24) + ".wav";
    files["0"] = bytes;
    media["0"] = name;
    audio = "[sound:" + name + "]";
  }
  const db = new SQL.Database(template);
  try {
    const row = db.exec("SELECT decks,models,conf FROM col")[0].values[0];
    const decks = JSON.parse(String(row[0])),
      models = JSON.parse(String(row[1])),
      conf = JSON.parse(String(row[2]));
    const deck = {
      ...decks[String(TEMPLATE_DECK)],
      id: deckId,
      name: card.deck.trim(),
      mod: now,
    };
    for (const k of ["lrnToday", "newToday", "revToday", "timeToday"])
      deck[k] = [0, 0];
    models[String(MODEL)].did = deckId;
    models[String(MODEL)].mod = now;
    conf.curDeck = deckId;
    conf.activeDecks = [deckId];
    conf.curModel = String(MODEL);
    conf.nextPos = 2;
    db.run("UPDATE col SET crt=?,mod=?,scm=?,decks=?,models=?,conf=?", [
      now,
      Date.now(),
      Date.now(),
      JSON.stringify({ [deckId]: deck }),
      JSON.stringify(models),
      JSON.stringify(conf),
    ]);
    const front = escape(card.front),
      back =
        (card.reading
          ? '<div class="reading">' + escape(card.reading) + "</div>"
          : "") + escape(card.back);
    const checksum = parseInt(
      (await digest(card.front, "SHA-1")).slice(0, 8),
      16,
    );
    db.run("INSERT INTO notes VALUES (?,?,?,?,?,?,?,?,?,?,?)", [
      noteId,
      identity.slice(0, 20),
      MODEL,
      now,
      -1,
      " savi reading ",
      [front, back, audio].join("\x1f"),
      card.front,
      checksum,
      0,
      "",
    ]);
    db.run("INSERT INTO cards VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
      noteId,
      noteId,
      deckId,
      0,
      now,
      -1,
      0,
      0,
      1,
      0,
      2500,
      0,
      0,
      0,
      0,
      0,
      0,
      "",
    ]);
    files["collection.anki2"] = db.export();
    files.media = strToU8(JSON.stringify(media));
    return zipSync(files, { level: 6 });
  } finally {
    db.close();
  }
}
