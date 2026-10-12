import { describe, expect, it } from "vitest";
import {
  BEAT_BUDGET,
  measure,
  sentencesOf,
  truncateAtSentence,
  withinBudget,
} from "./brevity";

describe("sentencesOf", () => {
  it("splits on terminators", () => {
    expect(sentencesOf("Hola. ¿Qué tal? Bien!")).toEqual([
      "Hola.",
      "¿Qué tal?",
      "Bien!",
    ]);
  });
  it("does not split an ellipsis into three", () => {
    expect(sentencesOf("Bueno... no sé.")).toEqual(["Bueno... no sé."]);
  });
  it(
    "treats a Spanish opening ¿ as part of its sentence, " + "not a terminator",
    () => {
      expect(sentencesOf("¿Tiene equipaje?")).toHaveLength(1);
    },
  );
  it("splits Japanese on 。", () => {
    expect(sentencesOf("はい。わかりました。", "ja")).toEqual([
      "はい。",
      "わかりました。",
    ]);
  });
  it("keeps a closing quote with its sentence", () => {
    expect(sentencesOf('Dijo "hola." Se fue.')).toEqual([
      'Dijo "hola."',
      "Se fue.",
    ]);
  });
  it("is empty for blank text", () => {
    expect(sentencesOf("   ")).toEqual([]);
  });
});

describe("measure", () => {
  it("counts words for a space-delimited language", () => {
    expect(measure("Buenos días, ¿tiene su pasaporte?", "es")).toEqual({
      units: 5,
      sentences: 1,
      unit: "words",
    });
  });

  it("counts CHARACTERS for Japanese", () => {
    // The reason this branch exists: a whole Japanese paragraph is one
    // whitespace token, so a word count would wave any length through.
    const m = measure("パスポートを見せてください。", "ja");
    expect(m.unit).toBe("chars");
    expect(m.units).toBe(12); // punctuation is not effort
  });

  it("handles a regional tag", () => {
    expect(measure("はい", "ja-JP").unit).toBe("chars");
    expect(measure("hola", "es-AR").unit).toBe("words");
  });
});

describe("withinBudget", () => {
  it("accepts a short two-sentence beat", () => {
    expect(withinBudget("Buenos días. ¿Su pasaporte?", "es")).toBe(true);
  });
  it("rejects three sentences even when short", () => {
    expect(withinBudget("Hola. Sí. Claro.", "es")).toBe(false);
  });
  it("rejects a long single sentence", () => {
    expect(withinBudget(`${"palabra ".repeat(60)}.`, "es")).toBe(false);
  });
  it("rejects a long Japanese line", () => {
    expect(withinBudget("あ".repeat(BEAT_BUDGET.maxCjkChars + 1), "ja")).toBe(
      false,
    );
  });
});

describe("truncateAtSentence", () => {
  it("leaves a within-budget beat untouched", () => {
    const r = truncateAtSentence("Buenos días. ¿Su pasaporte?", "es");
    expect(r).toEqual({
      text: "Buenos días. ¿Su pasaporte?",
      truncated: false,
    });
  });

  it("drops the third sentence", () => {
    const r = truncateAtSentence("Hola. Sí. Claro.", "es");
    expect(r.text).toBe("Hola. Sí.");
    expect(r.truncated).toBe(true);
  });

  it("never cuts mid-word", () => {
    // 45 words + 10 words = 55, over the 50-word limit, so the second
    // sentence has to go — on the boundary, not mid-word.
    const first = `${"palabra ".repeat(45).trim()}.`;
    const r = truncateAtSentence(
      `${first} ${"otra ".repeat(10).trim()}.`,
      "es",
    );
    expect(r.truncated).toBe(true);
    expect(r.text).toBe(first);
    expect(r.text.endsWith(".")).toBe(true);
    expect(r.text).not.toMatch(/palab$/);
  });

  it(
    "keeps ONE over-budget sentence whole " +
      "rather than producing a fragment",
    () => {
      // A beat ending "and then the officer—" reads as a bug to the learner and
      // as an unfinished thought to the next turn's model.
      const oneLong = `${"palabra ".repeat(80).trim()}.`;
      const r = truncateAtSentence(oneLong, "es");
      expect(r.text).toBe(oneLong);
      // Reported as truncated=false: nothing was dropped, the budget simply
      // lost.
      expect(r.truncated).toBe(false);
    },
  );

  it("truncates Japanese on 。", () => {
    const long = `${"あ".repeat(80)}。${"い".repeat(80)}。`;
    const r = truncateAtSentence(long, "ja");
    expect(r.truncated).toBe(true);
    expect(r.text.endsWith("。")).toBe(true);
  });
});

describe("Japanese sentences", () => {
  it("does not split inside quotation brackets", () => {
    expect(
      sentencesOf("「はい。わかりました。」と彼は言った。次へ。", "ja"),
    ).toEqual(["「はい。わかりました。」と彼は言った。", "次へ。"]);
  });

  it("rejoins a shortened reply without spaces", () => {
    const long =
      "すみません。" +
      "パスポートを見せてください。".repeat(4) +
      "ありがとうございます。";
    const { text, truncated } = truncateAtSentence(long, "ja", {
      ...BEAT_BUDGET,
      maxSentences: 2,
    });
    expect(truncated).toBe(true);
    expect(text).toBe("すみません。パスポートを見せてください。");
    expect(text).not.toContain(" ");
  });
});
