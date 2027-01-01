// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import DictionaryMeanings from "./DictionaryMeanings";

afterEach(cleanup);

it("groups repeated labels and preserves the order of every sense", () => {
  const meanings = Array.from({ length: 12 }, (_, i) => "Meaning " + (i + 1));
  render(
    <DictionaryMeanings
      data={{
        lang: "ja",
        entries: [
          {
            kanji: ["何と"],
            readings: ["なんと"],
            senses: meanings.map((meaning) => ({
              pos: ["expression"],
              glosses: [meaning],
            })),
          },
        ],
      }}
    />,
  );
  expect(screen.getAllByRole("heading")).toHaveLength(1);
  expect(screen.getAllByRole("listitem")).toHaveLength(4);
  fireEvent.click(screen.getByRole("button", { name: "All 12 meanings" }));
  expect(screen.getAllByRole("listitem").map((el) => el.textContent)).toEqual(
    meanings,
  );
  fireEvent.click(screen.getByRole("button", { name: "Fewer meanings" }));
  expect(screen.getAllByRole("listitem")).toHaveLength(4);
});

it.each([true, false])(
  "separates dictionary alternatives from the selected reading (compact %s)",
  (compact) => {
    const data = {
      lang: "ja-JP",
      entries: [
        {
          kanji: ["明日"],
          readings: [" アシタ ", "あした", "あす", "ｱｽ", " "],
          senses: [],
        },
      ],
    };
    const show = (reading?: string) => (
      <DictionaryMeanings data={data} compact={compact} reading={reading} />
    );
    const { rerender } = render(show("あした"));
    const alternatives = () =>
      screen.getByLabelText("Dictionary meanings").textContent;
    expect(alternatives()).toBe("Other reading あす");
    rerender(show("アス"));
    expect(alternatives()).toBe("Other reading アシタ");
    rerender(show());
    expect(alternatives()).toBe("Dictionary readings アシタ · あす");
  },
);

it("does not repeat the same Japanese reading in another script", () => {
  render(
    <DictionaryMeanings
      reading="きっぷ"
      data={{
        lang: "ja",
        entries: [
          { kanji: ["切符"], readings: ["キップ", "きっぷ"], senses: [] },
        ],
      }}
    />,
  );
  expect(screen.getByLabelText("Dictionary meanings").textContent).toBe("");
});

it("preserves the existing dictionary display outside Japanese", () => {
  render(
    <DictionaryMeanings
      reading="read"
      data={{
        lang: "en",
        entries: [{ kanji: [], readings: ["read", "red"], senses: [] }],
      }}
    />,
  );
  expect(screen.getByLabelText("Dictionary meanings").textContent).toBe("red");
});
