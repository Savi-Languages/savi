// @vitest-environment jsdom
import { expect, it } from "vitest";
import { highlightedTokens, highlightCardSentence, reviewHighlightTarget } from "./reviewTargetHighlight";
it("matches a phrase with a reading suffix across tokens without modifying its identity", () => {
  const target = "裏を取る（うらをとる）";
  expect(reviewHighlightTarget(target)).toBe("裏を取る");
  expect([...highlightedTokens([{ text: "裏" }, { text: "を" }, { text: "取る" }, { text: "ために" }], target)]).toEqual([0, 1, 2]);
  expect(reviewHighlightTarget("word (rare)")).toBe("word (rare)");
});
it("highlights an inflected target by lemma", () => {
  expect([...highlightedTokens([{ text: "帰ら", lemma: "帰る" }, { text: "なきゃ" }], "帰る（かえる）")]).toEqual([0]);
});
it("highlights a phrase across ruby and plain text, preserving readings and repeated occurrences", () => {
  const doc = new DOMParser().parseFromString('<section><div class="furigana">この<ruby>裏<rt>うら</rt></ruby>を<ruby>取る<rt>とる</rt></ruby>ために。裏を取る。</div></section>', "text/html");
  const section = doc.querySelector("section")!;
  highlightCardSentence([section], "裏を取る（うらをとる）");
  expect([...section.querySelectorAll("ruby.furigana-target")]).toHaveLength(2);
  expect(section.querySelectorAll("rt")).toHaveLength(2);
  expect([...section.querySelectorAll("span.furigana-target")].map(e => e.textContent)).toEqual(["を", "裏を取る"]);
  expect(section.textContent).toBe("この裏うらを取るとるために。裏を取る。");
});
it("retains existing server highlights for inflected forms", () => {
  const doc = new DOMParser().parseFromString('<section><div class="furigana"><span class="furigana-target">帰ら</span>なきゃ。</div></section>', "text/html");
  const section = doc.querySelector("section")!;
  const before = section.innerHTML;
  highlightCardSentence([section], "帰る");
  expect(section.innerHTML).toBe(before);
});
it("does not highlight a larger ruby word containing only a substring match", () => {
  const doc = new DOMParser().parseFromString('<section><div class="furigana"><ruby>受け取る<rt>うけとる</rt></ruby>。<ruby>取り消す<rt>とりけす</rt></ruby>。</div></section>', "text/html");
  const section = doc.querySelector("section")!;
  highlightCardSentence([section], "取る（とる）");
  highlightCardSentence([section], "取り");
  expect(section.querySelector(".furigana-target")).toBeNull();
  expect(section.textContent).toBe("受け取るうけとる。取り消すとりけす。");
});
