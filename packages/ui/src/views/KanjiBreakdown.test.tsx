// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import KanjiBreakdown, { KanjiSection } from "./KanjiBreakdown";
import KanjiCard from "./KanjiCard";

afterEach(cleanup);

it("keeps the list and its credits in the labelled breakdown", () => {
  render(
    <KanjiBreakdown title="Characters" credits={<p>Source</p>}>
      <KanjiCard kanji="分" />
    </KanjiBreakdown>,
  );
  const grid = screen.getByRole("region", { name: "Characters" });
  const list = grid.querySelector(".coast-kanji-list");
  expect(screen.getByRole("article").parentElement).toBe(list);
  expect(screen.getByText("Source").parentElement).toBe(grid);
});

it("keeps imported cards and Studio previews directly inside the grid", () => {
  const card = <KanjiCard kanji="分" />;
  const { rerender } = render(
    <KanjiSection title="Kanji" variant="review">
      {card}
    </KanjiSection>,
  );
  const grid = screen.getByRole("region", { name: "Kanji" });
  expect(grid.dataset.cardSection).toBe("kanji");
  expect(screen.getByRole("heading").className).toBe("font-medium");
  expect(screen.getByRole("article").parentElement).toBe(grid);
  rerender(
    <KanjiSection title="Kanji" variant="studio">
      {card}
    </KanjiSection>,
  );
  expect(screen.queryByRole("region")).toBeNull();
  expect(screen.getByRole("article").parentElement).toBe(grid);
  expect(grid.dataset.cardSection).toBeUndefined();
  expect(screen.getByRole("heading").className).toBe("");
});
