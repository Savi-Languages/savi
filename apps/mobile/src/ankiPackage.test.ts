import { expect, it } from "vitest";
import initSqlJs from "sql.js";
import { unzipSync, strFromU8 } from "fflate";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createAnkiPackage } from "./ankiPackage";
// A valid tiny PCM WAV; interop verifies this media is retained byte-for-byte.
const wav = new Uint8Array(44 + 3200),
  view = new DataView(wav.buffer);
const ascii = (offset: number, text: string) =>
  [...text].forEach((c, i) => (wav[offset + i] = c.charCodeAt(0)));
ascii(0, "RIFF");
view.setUint32(4, wav.length - 8, true);
ascii(8, "WAVEfmt ");
view.setUint32(16, 16, true);
view.setUint16(20, 1, true);
view.setUint16(22, 1, true);
view.setUint32(24, 16000, true);
view.setUint32(28, 32000, true);
view.setUint16(32, 2, true);
view.setUint16(34, 16, true);
ascii(36, "data");
view.setUint32(40, 3200, true);
const card = {
  key: "qa-only",
  deck: "Savi QA",
  front: "秩序を守る。",
  back: "Keep order. <literal>\x1f",
  reading: "ちつじょ",
  audioBase64: Buffer.from(wav).toString("base64"),
};
it(
  "exports a real SQLite deck with stable identity, escaped content and " +
    "original media",
  async () => {
    const SQL = await initSqlJs();
    const template = new Uint8Array(
      readFileSync(resolve("src/assets/anki-template.anki2")),
    );
    const first = unzipSync(await createAnkiPackage(card, SQL, template, "qa"));
    const second = unzipSync(
      await createAnkiPackage(card, SQL, template, "qa"),
    );
    const a = new SQL.Database(first["collection.anki2"]),
      b = new SQL.Database(second["collection.anki2"]);
    expect(a.exec("SELECT guid FROM notes")).toEqual(
      b.exec("SELECT guid FROM notes"),
    );
    expect(a.exec("SELECT count(*) FROM cards")[0].values[0][0]).toBe(1);
    expect(a.exec("SELECT reps FROM cards")[0].values[0][0]).toBe(0);
    expect(String(a.exec("SELECT flds FROM notes")[0].values[0][0])).toContain(
      "&lt;literal&gt;",
    );
    expect(
      String(a.exec("SELECT flds FROM notes")[0].values[0][0]).split("\x1f"),
    ).toHaveLength(3);
    const media = JSON.parse(strFromU8(first.media));
    expect(media["0"]).toMatch(/^savi-.*\.wav$/);
    expect(first["0"]).toEqual(wav);
    a.close();
    b.close();
    const plain = await createAnkiPackage(card, SQL, template, "qa");
    mkdirSync(resolve("../../.test-runtime"), { recursive: true });
    writeFileSync(
      resolve("../../.test-runtime/anki-export-fixture.apkg"),
      plain,
    );
  },
);
it(
  "refuses empty front or oversized " + "media before package construction",
  async () => {
    const SQL = await initSqlJs();
    const template = new Uint8Array(
      readFileSync(resolve("src/assets/anki-template.anki2")),
    );
    await expect(
      createAnkiPackage({ ...card, front: "" }, SQL, template, "qa"),
    ).rejects.toThrow("front");
    await expect(
      createAnkiPackage(
        { ...card, audioBase64: "x".repeat(12_000_001) },
        SQL,
        template,
        "qa",
      ),
    ).rejects.toThrow("shorter");
  },
);
