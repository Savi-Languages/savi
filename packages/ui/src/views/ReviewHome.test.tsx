// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ReviewEpisodeShelf from "./ReviewEpisodeShelf";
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

// A numbered query can match a raw page of candidates before the exact
// episode arrives. A WebView without IntersectionObserver can page by hand.
it("reserves the empty result for the last episode page", async () => {
  const episode = (title: string) => ({
    show: "Archive",
    key: title,
    title,
    ready: 1,
    saved: 1,
    nextDue: null,
  });
  render(
    <ReviewEpisodeShelf
      lang="ja"
      active
      show="Archive"
      revision={0}
      selectShow={vi.fn()}
      fetchPage={async ({ q, after }) => ({
        items: [],
        episodes: [episode(after ? "S01E10" : "S01E100")],
        next: q === "10" && !after ? "later" : null,
      })}
      openLegacy={vi.fn()}
      sync={vi.fn()}
      start={vi.fn()}
    />,
  );
  const field = screen.getByRole("searchbox");
  fireEvent.change(field, { target: { value: "Episode 10" } });
  const next = await screen.findByRole("button", { name: "Load more" });
  expect(screen.queryByText("No matching episodes.")).toBeNull();
  fireEvent.click(next);
  await screen.findByRole("button", { name: /^Review Archive, S01E10,/ });
  fireEvent.change(field, { target: { value: "Episode 2" } });
  await screen.findByText("No matching episodes.");
});
