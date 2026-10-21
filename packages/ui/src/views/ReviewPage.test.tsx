// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ReviewPage from "./ReviewPage";

vi.mock("../lib/appLang", () => ({ useAppLang: () => "es" }));
vi.mock("../lib/todayReviewClient", () => ({ todayScope: () => "account-a" }));
vi.mock("./UrgencyCurve", () => ({ default: () => null }));
vi.mock("./WatchingReview", () => ({ default: () => null }));
vi.mock("./ReviewView", () => ({ default: () => null }));
vi.mock("./TodayReview", () => ({ default: () => null }));

beforeEach(() => { const stored = new Map<string, string>(); vi.stubGlobal("localStorage", {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => { stored.set(key, value); },
}); });
afterEach(cleanup);

const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

it("renders every review option through one card style, with an SVG icon and no emoji", () => {
  render(<ReviewPage />);
  const options = screen.getAllByRole("button");
  expect(options.map((b) => b.textContent)).toEqual([
    expect.stringContaining("Today · Preview"),
    expect.stringContaining("Review by episode"),
    expect.stringContaining("Flashcards"),
  ]);

  // One layout, one border, one hover treatment — the #56 cards had drifted
  // (no icon, no chevron, a permanent accent edge on one of them).
  const classes = new Set(options.map((b) => b.className));
  expect(classes.size).toBe(1);
  const tokens = [...classes][0].split(/\s+/);
  expect(tokens).toContain("border-border");
  expect(tokens).toContain("hover:border-accent");
  expect(tokens).not.toContain("border-accent");

  for (const b of options) {
    // Inline SVG in the AppShell style, not an emoji — emoji render
    // inconsistently across the three webviews.
    expect(b.querySelector("svg[aria-hidden]")).not.toBeNull();
    expect(b.textContent ?? "").not.toMatch(EMOJI);
    expect(b.textContent).toContain("›");
  }
});

it("edits shared card preferences once on Review and retains them after reopening", () => {
  const { unmount } = render(<ReviewPage />);
  const settings = screen.getByRole("region", { name: "Review settings" });
  expect(settings.textContent).toContain("Card display");
  fireEvent.click(screen.getByLabelText("Original sentence hint"));
  unmount();
  render(<ReviewPage />);
  expect((screen.getByLabelText("Original sentence hint") as HTMLInputElement).checked).toBe(true);
});
