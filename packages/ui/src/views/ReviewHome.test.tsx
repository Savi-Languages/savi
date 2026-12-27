// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ReviewHome from "./ReviewHome";

vi.mock("../lib/showLibrary", () => ({
  useShowLibrary: () => ({
    episodes: [
      { id: "a", show: "Recorded" },
      { id: "b", show: "Recorded" },
      { id: "c", show: "Already studied" },
    ],
  }),
}));
vi.mock("../lib/instances", () => ({
  api: { getReviewOverview: async () => ({ backlogSize: 1 }) },
}));
vi.mock("../lib/watchReview", () => ({
  watchReviewRequest: async () => ({ shows: ["Already studied", "Archive"] }),
}));
vi.mock("./ShowArtwork", () => ({ default: () => null }));
vi.mock("./SubtitlePreferences", () => ({ default: () => null }));
afterEach(cleanup);

it("opens shows from recordings even when they have no cards", async () => {
  const chooseShow = vi.fn();
  render(
    <ReviewHome
      lang="ja"
      mode="comprehension"
      start={vi.fn()}
      disabled={false}
      chooseShow={chooseShow}
      episodes={<button>Browse</button>}
    >
      Preferences
    </ReviewHome>,
  );
  await screen.findByRole("button", { name: "Archive" });
  expect(
    screen.getAllByRole("button", { name: "Already studied" }),
  ).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Recorded" }));
  expect(chooseShow).toHaveBeenCalledWith("Recorded");
});
