import { it, expect, vi } from "vitest";
import { analyzeAnkiEvidence } from "./ankiEvidence";
const note = {
  fields: { Expression: "学校に行く" },
  cards: [{ intervalDays: 21, reps: 3, queue: 2 }],
};
it(
  "accepts prompts containing reportable raw parts, without treating " +
    "merged labels as reportable",
  async () => {
    const analyze = vi.fn(async (lines: { index: number; text: string }[]) => ({
      lang: "ja",
      lines: lines.map((l) => ({
        index: l.index,
        tokens: [
          {
            text: l.text,
            lemma: "merged",
            parts: [
              { text: "学校", lemma: "学校" },
              { text: "に" },
              { text: "行く", lemma: "行く" },
            ],
          },
        ],
      })),
    }));
    const result = await analyzeAnkiEvidence([note], 1000, analyze);
    expect(result.entries).toEqual([
      {
        text: "学校に行く",
        method: "explicit expression",
        intervalDays: 21,
        reviewed: true,
        suspended: false,
      },
    ]);
    const particles = await analyzeAnkiEvidence(
      [{ ...note, fields: { Expression: "には" } }],
      1000,
      async () => ({
        lang: "ja",
        lines: [
          {
            index: 0,
            tokens: [
              {
                text: "には",
                lemma: "には",
                parts: [{ text: "に" }, { text: "は" }],
              },
            ],
          },
        ],
      }),
    );
    expect(particles.entries).toEqual([]);
  },
);
it(
  "rejects mismatched or incomplete analyzer results instead of uploading " +
    "partial evidence",
  async () => {
    for (const lines of [
      [],
      [{ index: 0, tokens: [{ text: "違う", lemma: "違う" }] }],
      [{ index: 1, tokens: [{ text: "学校に行く", lemma: "学校" }] }],
    ]) {
      await expect(
        analyzeAnkiEvidence([note], 1000, async () => ({ lang: "ja", lines })),
      ).rejects.toThrow("incomplete");
    }
  },
);
it(
  "bounds sequential analysis requests by UTF-8 bytes and preserves every " +
    "candidate",
  async () => {
    const notes = Array.from({ length: 1000 }, (_, i) => ({
      ...note,
      fields: { Expression: "学".repeat(300) + i },
    }));
    let count = 0;
    const analyze = vi.fn(async (lines: { index: number; text: string }[]) => {
      expect(
        new TextEncoder().encode(lines.map((l) => l.text).join("")).length,
      ).toBeLessThanOrEqual(400000);
      count += lines.length;
      return {
        lang: "ja",
        lines: lines.map((l) => ({
          index: l.index,
          tokens: [{ text: l.text, lemma: "学" }],
        })),
      };
    });
    const result = await analyzeAnkiEvidence(notes, 1000, analyze);
    expect(count).toBe(1000);
    expect(analyze.mock.calls.length).toBeGreaterThan(1);
    expect(result.entries.length).toBe(1000);
  },
);

it(
  "treats an empty parts array as an undivided token, not as parts that " +
    "rebuild nothing",
  async () => {
    // The analyzer sends `parts: []` for a token it did not split. [] is
    // truthy, so the rebuild check ran against "" and every refresh on this
    // device died at line 0 with "Anki text analysis was incomplete".
    const analyze = vi.fn(async (lines: { index: number; text: string }[]) => ({
      lang: "ja",
      lines: lines.map((l) => ({
        index: l.index,
        tokens: [{ text: l.text, lemma: "学校", parts: [] }],
      })),
    }));
    const result = await analyzeAnkiEvidence([note], 1000, analyze);
    // Not merely "does not throw": the token's own lemma must still make the
    // note reportable, which `parts ?? [t]` also got wrong for an empty array.
    expect(result.entries).toEqual([
      {
        text: "学校に行く",
        method: "explicit expression",
        intervalDays: 21,
        reviewed: true,
        suspended: false,
      },
    ]);
  },
);

it(
  "still rejects parts that genuinely fail to rebuild their token, and " +
    "says how",
  async () => {
    const analyze = vi.fn(async (lines: { index: number; text: string }[]) => ({
      lang: "ja",
      lines: lines.map((l) => ({
        index: l.index,
        tokens: [{ text: l.text, lemma: "x", parts: [{ text: "学" }] }],
      })),
    }));
    await expect(analyzeAnkiEvidence([note], 1000, analyze)).rejects.toThrow(
      /1 parts rebuilt 1 chars, token has 5/,
    );
  },
);

it("names a dropped line rather than failing anonymously", async () => {
  const analyze = vi.fn(async () => ({ lang: "ja", lines: [] }));
  await expect(analyzeAnkiEvidence([note], 1000, analyze)).rejects.toThrow(
    /0 lines returned for 1 sent/,
  );
});
