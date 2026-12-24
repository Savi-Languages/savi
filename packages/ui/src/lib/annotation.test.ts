import { describe, expect, it } from "vitest";
import { wordClass } from "./annotation";
import type { AnnotatedToken } from "./types";

const tok = (t: Partial<AnnotatedToken>): AnnotatedToken => ({
  text: "x",
  ...t,
});

describe("wordClass", () => {
  it("does not color function words / punctuation (no lemma)", () => {
    expect(wordClass(tok({ text: "を" }))).toBeUndefined();
    expect(wordClass(tok({ text: "。" }))).toBeUndefined();
  });

  it("dims known words", () => {
    expect(wordClass(tok({ lemma: "ある", bucket: "known" }))).toBe("w-known");
  });

  it("ambers learning words (word box)", () => {
    expect(wordClass(tok({ lemma: "黙秘", bucket: "word_box" }))).toBe(
      "w-learning",
    );
  });

  it("highlights new words", () => {
    expect(wordClass(tok({ lemma: "容疑", bucket: "new" }))).toBe("w-new");
  });

  it("highlights an unseen content word (lemma but no bucket) as new", () => {
    expect(wordClass(tok({ lemma: "未知" }))).toBe("w-new");
  });
});
