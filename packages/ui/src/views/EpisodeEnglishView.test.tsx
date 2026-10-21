// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import EpisodeEnglishView from "./EpisodeEnglishView";
import { loadEpisodeEnglishSource } from "../lib/episodeEnglish";
import { translateSentenceInContext } from "../lib/todaySentenceMeaning";
vi.mock("../lib/todayReviewClient", () => ({ todayScope: () => "test" }));
vi.mock("../lib/episodeEnglish", () => ({
  loadEpisodeEnglishSource: vi.fn(),
  surroundingDialogue: () => "Nearby dialogue",
}));
vi.mock("../lib/todaySentenceMeaning", () => ({ translateSentenceInContext: vi.fn() }));
vi.mock("../lib/navigation", () => ({ navigate: vi.fn() }));
const episode = { source: "daemon", id: "Test/Episode", show: "Test", title: "Episode", lang: "ja" } as any;
const cues = Array.from({ length: 45 }, (_, i) => ({
  text: `English sentence ${i + 1}`,
  startMs: i * 2000,
  endMs: i * 2000 + 1500,
}));
beforeEach(() => {
  vi.clearAllMocks();
  HTMLElement.prototype.scrollTo = vi.fn();
});
afterEach(cleanup);
it("shows saved English without AI, paginates, and scrolls the reader itself", async () => {
  vi.mocked(loadEpisodeEnglishSource).mockResolvedValue({ scope: "full", cues, english: { cues } as any });
  render(<EpisodeEnglishView episode={episode} onBack={() => {}} />);
  await screen.findByText("English sentence 20");
  expect(screen.queryByText("English sentence 21")).toBeNull();
  expect(translateSentenceInContext).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText("English sentence 21")).toBeTruthy();
  expect(HTMLElement.prototype.scrollTo).toHaveBeenCalledWith(0, 0);
});
it("limits generated work to two in flight and stops scheduling after leaving", async () => {
  vi.mocked(loadEpisodeEnglishSource).mockResolvedValue({ scope: "captured", cues });
  const pending: Array<(s: string) => void> = [];
  vi.mocked(translateSentenceInContext).mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  const view = render(<EpisodeEnglishView episode={episode} onBack={() => {}} />);
  await waitFor(() => expect(translateSentenceInContext).toHaveBeenCalledTimes(2));
  view.unmount();
  await act(async () => {
    pending.forEach((resolve) => resolve("Translated."));
  });
  expect(translateSentenceInContext).toHaveBeenCalledTimes(2);
});
it("only generates the current twenty-cue page using context", async () => {
  vi.mocked(loadEpisodeEnglishSource).mockResolvedValue({ scope: "full", cues });
  vi.mocked(translateSentenceInContext).mockResolvedValue("Translated.");
  render(<EpisodeEnglishView episode={episode} onBack={() => {}} />);
  await waitFor(() => expect(translateSentenceInContext).toHaveBeenCalledTimes(20));
  expect(translateSentenceInContext).toHaveBeenCalledWith("test", "ja", cues[0].text, "Nearby dialogue");
});
