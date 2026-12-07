// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";
import type { LibraryEpisode } from "../lib/driveLibrary";
import { studyEpisode } from "../lib/episodeStudy";
import { existingRecap } from "../lib/recapSource";
import SynthesisView from "./SynthesisView";

vi.mock("../lib/episodeStudy", async (original) => ({
  ...(await original<typeof import("../lib/episodeStudy")>()),
  studyEpisode: vi.fn(),
}));
vi.mock("../lib/recapSource", () => ({ existingRecap: vi.fn() }));

const episode: LibraryEpisode = {
  id: "ep1",
  title: "Rain",
  source: "drive",
  lang: "ja",
  lineCount: 7,
  durationMs: 93000,
  takeCount: 1,
};

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("keeps a saved recap playable and retries vocabulary", async () => {
  vi.mocked(existingRecap).mockResolvedValue({ url: "saved.m4a" });
  vi.mocked(studyEpisode)
    .mockRejectedValueOnce(new ApiError(404, "Missing", "/v2/study/episode"))
    .mockResolvedValueOnce({
      annotated: { lang: "ja", lines: [] },
      synthesis: {
        episodeId: episode.id,
        lang: "ja",
        knownTokens: 3,
        reportableTokens: 4,
        new: [],
        wordBox: [],
      },
    });
  const { container } = render(
    <SynthesisView episode={episode} onBack={() => {}} />,
  );
  expect(
    await screen.findByText(
      "Vocabulary analysis is unavailable on this server.",
    ),
  ).toBeTruthy();
  expect(screen.getByText("1:33 · 7 subtitle lines")).toBeTruthy();
  expect(container.querySelector("audio")?.getAttribute("src")).toBe(
    "saved.m4a",
  );
  expect(screen.queryByRole("button", { name: "Rebuild" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Retry vocabulary analysis" }),
  );
  expect(await screen.findByText("75%")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Rebuild" })).toBeTruthy();
  expect(screen.queryByText(/unavailable on this server/)).toBeNull();
});

it("distinguishes a missing transcript from a missing service", async () => {
  vi.mocked(existingRecap).mockResolvedValue(null);
  vi.mocked(studyEpisode).mockRejectedValue(
    new ApiError(404, "File missing", "/drive/files/transcript"),
  );
  render(<SynthesisView episode={episode} onBack={() => {}} />);
  expect(
    await screen.findByText("Vocabulary analysis could not be loaded."),
  ).toBeTruthy();
  expect(screen.queryByText(/unavailable on this server/)).toBeNull();
});
