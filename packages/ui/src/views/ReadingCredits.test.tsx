// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import notices from "../coast/studio/notices.txt?raw";
import levels from
  "../../../../crates/savi-study/src/data/KANJI-LEVELS-LICENSE.txt?raw";
import ReadingCredits from "./ReadingCredits";

afterEach(cleanup);

it("includes the full icon and font notices in a closed disclosure", () => {
  render(<ReadingCredits />);
  const summary = screen.getByText("Font and icon licenses");
  const details = summary.closest("details")!;
  expect(details.open).toBe(false);
  fireEvent.click(summary);
  expect(details.open).toBe(true);
  expect(details.textContent).toContain(notices);
  for (const author of [
    "Lucide Icons and Contributors",
    "Cole Bemis",
    "DM Sans Project Authors",
    "Newsreader Project Authors",
  ])
    expect(details.textContent).toContain(author);
  fireEvent.click(summary);
  expect(details.open).toBe(false);
});

it("keeps the kanji license readable without visiting GitHub", () => {
  render(<ReadingCredits />);
  const summary = screen.getByText("Kanji level credits and license");
  fireEvent.click(summary);
  const details = summary.closest("details")!;
  expect(details.open).toBe(true);
  expect(details.textContent).toContain(levels);
  expect(screen.getByRole("link", { name: "Kanji data license" })).toBeTruthy();
});
