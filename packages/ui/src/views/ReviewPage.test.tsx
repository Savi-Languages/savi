// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ReviewPage from "./ReviewPage";

vi.mock("../lib/appLang", () => ({ useAppLang: () => "es" }));
vi.mock("./UrgencyCurve", () => ({ default: () => null }));
vi.mock("./ImmersionStudio", () => ({ default: () => null }));
vi.mock("./WatchingReview", () => ({ default: () => null }));
vi.mock("./ReviewView", () => ({
  default: ({ episodeChoice }: { episodeChoice: React.ReactNode }) => (
    <section aria-label="Mixed practice">{episodeChoice}</section>
  ),
}));

afterEach(cleanup);

it("opens mixed practice directly with an episode choice", () => {
  render(<ReviewPage />);
  expect(screen.getByLabelText("Mixed practice")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: /Review by episode/ }),
  ).toBeTruthy();
  expect(screen.queryByText("Flashcards")).toBeNull();
});
