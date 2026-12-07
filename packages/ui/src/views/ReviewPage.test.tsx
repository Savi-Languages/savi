// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ReviewPage from "./ReviewPage";

vi.mock("../lib/appLang", () => ({ useAppLang: () => "es" }));
vi.mock("./UrgencyCurve", () => ({ default: () => null }));
vi.mock("./ImmersionStudio", () => ({ default: () => null }));
vi.mock("./WatchingReview", () => ({ default: () => null }));
vi.mock("./ReviewView", () => ({ default: () => null }));

afterEach(cleanup);

const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

it(
  "renders every review option through one card style, with an SVG icon and " +
    "no emoji",
  () => {
    render(<ReviewPage />);
    const options = screen.getAllByRole("button");
    expect(options.map((b) => b.textContent)).toEqual([
      expect.stringContaining("Review by episode"),
      expect.stringContaining("Flashcards"),
      expect.stringContaining("Immersion practice"),
      expect.stringContaining("Situation practice"),
    ]);

    // One layout, one border, one hover treatment — the #56 cards had drifted
    // (no icon, no chevron, a permanent accent edge on one of them).
    const classes = new Set(options.map((b) => b.className));
    expect(classes.size).toBe(1);
    const tokens = [...classes][0].split(/\s+/);
    expect(tokens).toContain("hover:bg-surface-2");
    expect(tokens).toContain("focus-visible:bg-surface-2");
    expect(tokens).not.toContain("border-accent");

    for (const b of options) {
      // Inline SVG in the AppShell style, not an emoji — emoji render
      // inconsistently across the three webviews.
      expect(b.querySelector("svg[aria-hidden]")).not.toBeNull();
      expect(b.textContent ?? "").not.toMatch(EMOJI);
      expect(b.textContent).toContain("›");
    }
  },
);
