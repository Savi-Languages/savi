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
        term: "何と",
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
