import { expect, it } from "vitest";
import { readingExpression } from "./readingExpression";
it(
  "retains exact timing only when a longer expression covers whole aligned " +
    "tokens",
  () => {
    const tokens = [
      { text: "屋根", startMs: 20, endMs: 300 },
      { text: "裏", startMs: 300, endMs: 600 },
      { text: "の", startMs: 600, endMs: 700 },
    ];
    expect(readingExpression("屋根裏", 0, tokens)).toMatchObject({
      text: "屋根裏",
      lemma: "屋根裏",
      textOffset: 0,
      startMs: 20,
      endMs: 600,
    });
    expect(
      readingExpression("屋根", 0, [
        { text: "屋根裏", startMs: 20, endMs: 600 },
      ]).startMs,
    ).toBeUndefined();
    expect(
      readingExpression("屋根裏", 0, [{ text: "屋根" }, { text: "裏" }])
        .startMs,
    ).toBeUndefined();
  },
);
it("uses the selected occurrence and never invents vocabulary evidence", () => {
  const token = readingExpression("猫", 2, [
    { text: "猫", startMs: 0, endMs: 100 },
    { text: "と" },
    { text: "猫", startMs: 300, endMs: 400 },
  ]);
  expect(token.startMs).toBe(300);
  expect(token.status).toBeUndefined();
  expect(token.reportable).toBe(false);
});
