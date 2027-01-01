// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import { learnerKey } from "../lib/localEvidence";
import { clearPageSnapshots } from "../lib/usePageSnapshot";
import * as review from "../lib/watchReview";
import RecallExamples from "./RecallExamples";

const known = {
  id: "saved",
  lang: "ja",
  focus: "猫",
  meaning: "cat",
  bookmarked: true,
  feedback: "already_known",
  createdAtMs: 30,
};
const practice = {
  ...known,
  id: "scheduled",
  focus: "駅",
  meaning: "station",
  state: "scheduled",
  bookmarked: false,
  feedback: null,
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearPageSnapshots();
  api.setToken("");
});
async function open() {
  api.setToken("dev:recall");
  const owner = learnerKey()!;
  await act(async () => {
    render(
      <RecallExamples
        owner={owner}
        lang="ja"
        terms={["猫", "駅"]}
        close={vi.fn()}
      />,
    );
  });
}

it("finds a Known bookmark omitted from the practice response", async () => {
  vi.spyOn(review, "watchReviewRequest").mockImplementation(async (path) => ({
    items: path === "?saved=true" ? [known] : [],
  }));
  await open();
  expect(screen.getByText("猫 · cat")).toBeTruthy();
  expect(screen.queryByText(/No matching/)).toBeNull();
});

it("includes scheduled sources and deduplicates shared bookmarks", async () => {
  vi.spyOn(review, "watchReviewRequest").mockImplementation(async (path) => ({
    items:
      path === "?saved=true"
        ? [known, { ...known, id: "other", lang: "zh", meaning: "different" }]
        : [practice, known],
  }));
  await open();
  expect(screen.getByText("猫 · cat")).toBeTruthy();
  expect(screen.getByText("駅 · station")).toBeTruthy();
  expect(screen.queryByText(/different/)).toBeNull();
});

it("retries a failed list without hiding the other examples", async () => {
  let offline = true;
  vi.spyOn(review, "watchReviewRequest").mockImplementation(async (path) => {
    if (path === "?saved=true" && offline) throw Error("offline");
    return { items: path === "?saved=true" ? [known] : [practice] };
  });
  await open();
  expect(screen.getByText("駅 · station")).toBeTruthy();
  expect(screen.queryByText(/No matching/)).toBeNull();
  offline = false;
  await act(async () => {
    fireEvent.click(screen.getByText("Retry loading examples"));
  });
  expect(screen.getByText("猫 · cat")).toBeTruthy();
  expect(screen.getByText("駅 · station")).toBeTruthy();
  expect(screen.queryByText("Retry loading examples")).toBeNull();
});
