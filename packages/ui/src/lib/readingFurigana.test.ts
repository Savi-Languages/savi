import { expect, it } from "vitest";
import { hiraganaReading } from "./readingFurigana";

it("displays tokenizer and imported readings in hiragana", () => {
  expect(hiraganaReading("リョコウ" )).toBe("りょこう");
  expect(hiraganaReading("ガッコウ・スーパー" )).toBe("がっこう・すーぱー");
  expect(hiraganaReading("ﾘｮｺｳ ｶﾞｯｺｳ" )).toBe("りょこう がっこう");
  expect(hiraganaReading("ヴヷヽヾ" )).toBe("ゔわ\u3099ゝゞ");
  expect(hiraganaReading("りょこう" )).toBe("りょこう");
});
