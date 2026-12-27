// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ShowTile } from "./RelistenPage";
import { resetPosterCache } from "../lib/usePoster";
import type { ShowEntry } from "../lib/showLibrary";
const poster = vi.hoisted(() => vi.fn());
vi.mock("../lib/instances", () => ({ api: { showPoster: poster } }));

const show: ShowEntry = {
  key: "netflix:1",
  label: "Blue Sky",
  episodeCount: 1,
  newestAtMs: null,
  cover: {
    id: "Blue Sky/S01E01",
    title: "S01E01",
    source: "drive",
    lang: "ja",
    durationMs: 10000,
    lineCount: 2,
    takeCount: 1,
  },
};
afterEach(() => {
  cleanup();
  poster.mockReset();
  resetPosterCache();
});

it("retries artwork and recovers from broken images", async () => {
  poster.mockRejectedValueOnce(new TypeError("Offline")).mockResolvedValue({
    backdropUrl: "/unavailable-wide.jpg",
    posterUrl: "/unavailable-tall.jpg",
  });
  const tile = () => render(<ShowTile show={show} onOpen={() => {}} />);
  const first = tile();
  await waitFor(() => expect(poster).toHaveBeenCalledTimes(1));
  first.unmount();
  const { container } = tile();
  const image = () => container.querySelector("img");
  await waitFor(() =>
    expect(image()?.getAttribute("src")).toBe("/unavailable-wide.jpg"),
  );
  expect(screen.getByText("BS")).toBeTruthy();
  fireEvent.error(image()!);
  expect(image()?.getAttribute("src")).toBe("/unavailable-tall.jpg");
  fireEvent.error(image()!);
  expect(image()).toBeNull();
  expect(screen.getByText("BS")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Blue Sky 1 episode" }),
  ).toBeTruthy();
});
