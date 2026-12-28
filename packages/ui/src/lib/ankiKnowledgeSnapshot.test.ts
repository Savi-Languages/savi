import { describe, it, expect } from "vitest";
import {
  cleanAnkiField,
  ankiCandidateTexts,
  buildAnkiSnapshot,
  type EvidenceNote,
} from "./ankiKnowledgeSnapshot";
const card = (intervalDays = 30, reps = 5, queue = 2) => ({
  intervalDays,
  reps,
  queue,
});
const note = (
  fields: Record<string, string>,
  cards = [card()],
): EvidenceNote => ({ fields, cards });
const snapshot = (notes: EvidenceNote[]) =>
  buildAnkiSnapshot(notes, new Set(ankiCandidateTexts(notes)), 1234);
describe("mobile Anki evidence reduction", () => {
  it(
    "retains Japanese answer-side evidence for English-front production " +
      "cards",
    () => {
      const notes = [
        note({ Front: "I came three years ago.", Back: "三年前に来ました。" }),
      ];
      const result = buildAnkiSnapshot(
        notes,
        new Set(["三年前に来ました。"]),
        1234,
      );
      expect(result.entries).toEqual([
        {
          text: "三年前に来ました。",
          method: "whole card prompt",
          intervalDays: 30,
          reviewed: true,
          suspended: false,
        },
      ]);
      expect(result.entries.some((e) => e.text === "来る")).toBe(false);
    },
  );
  it(
    "preserves ruby cleanup and highlighted targets without importing " +
      "every sentence word",
    () => {
      expect(
        cleanAnkiField(
          "私[わたし]は <b> 学校[がっこう]</b>に行く（がっこう） [sound:a.mp3]",
        ),
      ).toBe("私は 学校に行く");
      const result = snapshot([
        note({ Front: "彼は<b>黙秘[もくひ]</b>を続ける。" }),
      ]);
      expect(result.entries).toEqual([
        {
          text: "黙秘",
          method: "highlighted target",
          intervalDays: 30,
          reviewed: true,
          suspended: false,
        },
      ]);
    },
  );
  it(
    "uses the first reportable preferred " + "field and handles cloze focus",
    () => {
      const notes = [
        note({ Expression: "noise", Front: "ここは{{c1::静か::quiet}}です。" }),
      ];
      const result = buildAnkiSnapshot(notes, new Set(["静か"]), 1234);
      expect(result.entries[0].text).toBe("静か");
      expect(result.entries[0].method).toBe("highlighted target");
    },
  );
  it(
    "does not call a new active card learned because a suspended sibling " +
      "is mature",
    () => {
      const result = snapshot([
        note({ Expression: "雨" }, [card(100, 20, -1), card(0, 0, 0)]),
      ]);
      expect(result.entries[0]).toMatchObject({
        intervalDays: 0,
        reviewed: false,
        suspended: false,
      });
    },
  );
  it("retains all-suspended status and strongest duplicate evidence", () => {
    const result = snapshot([
      note({ Word: "雨" }, [card(60, 5, -1)]),
      note({ Word: "雨" }, [card(20, 5, 2)]),
      note({ Word: "猫" }, [card(-60, 1, 1)]),
    ]);
    expect(result.entries.find((e) => e.text === "雨")).toMatchObject({
      intervalDays: 20,
      reviewed: true,
      suspended: false,
    });
    expect(result.entries.find((e) => e.text === "猫")).toMatchObject({
      intervalDays: 0,
      reviewed: false,
    });
  });
  it(
    "honors the analyzer gate and excludes oversized fields and cardless " +
      "notes",
    () => {
      const notes = [
        note({ Expression: "を" }),
        note({ Expression: "あ".repeat(501) }),
        note({ Word: "雨" }, []),
      ];
      expect(buildAnkiSnapshot(notes, new Set(), 1234).entries).toEqual([]);
    },
  );
  it("keeps strongest entries within the serialized byte budget", () => {
    const notes = Array.from({ length: 11000 }, (_, i) =>
      note({ Word: "語" + i }, [card(i, 1)]),
    );
    const result = snapshot(notes);
    expect(result.entries).toHaveLength(10000);
    expect(result.truncated).toBe(true);
    expect(result.entries[0].intervalDays).toBe(10999);
    expect(
      new TextEncoder().encode(JSON.stringify(result)).length,
    ).toBeLessThan(1500000);
  });
  it(
    "rejects missing or invalid scheduling " + "values rather than guessing",
    () => {
      expect(() =>
        snapshot([
          note({ Word: "雨" }, [{ intervalDays: NaN, reps: 2, queue: 2 }]),
        ]),
      ).toThrow();
    },
  );
});
it(
  "keeps desktop Unicode order for supplementary kanji when evidence " +
    "scores tie",
  () => {
    const notes = ["𠀀", "豈"].map((text) => ({
      fields: { Expression: text },
      cards: [{ intervalDays: 1, reps: 1, queue: 2 }],
    }));
    expect(
      buildAnkiSnapshot(notes, new Set(["𠀀", "豈"]), 1000).entries.map(
        (e) => e.text,
      ),
    ).toEqual(["豈", "𠀀"]);
  },
);
