// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TodayPrompt } from "../lib/todayReview";
const mocks = vi.hoisted(() => ({
  details: vi.fn(), reviewAudio: vi.fn(), create: vi.fn(), dispose: vi.fn(),
  scope: "account-a", revoke: vi.fn(),
}));
vi.mock("../lib/todayReviewClient", () => ({ todayScope: () => mocks.scope, loadTodayDetails: mocks.details }));
vi.mock("../lib/watchReview", () => ({ reviewAudio: mocks.reviewAudio }));
vi.mock("../lib/immersion", () => ({ immersionLibrary: vi.fn() }));
vi.mock("../lib/encounterLine", () => ({ resolveEncounterLine: vi.fn(), SidecarCache: vi.fn() }));
vi.mock("../lib/audioSource", () => ({ resolveAudioUrl: vi.fn() }));
vi.mock("../lib/playbackElement", () => ({ createPlaybackAudio: mocks.create, disposePlaybackAudio: mocks.dispose }));
// The separate rich-card sanitizer tests own the HTML trust boundary.
vi.mock("./ReviewCardDetails", () => ({ safeCardNode: () => null }));
import TodayReviewCard from "./TodayReviewCard";
const word: TodayPrompt = {
  owner: "word", id: "word:1", lang: "ja", target: "帰る", answer: "go home",
  card: { lemma: "帰る", direction: "production", urgency: 1, exploration: false, senses: [] },
  sense: { senseKey: "home", gloss: "go home", generated: false, urgency: 1, retrievability: .5 },
};
const listening = { ...word, owner: "episode", item: {
  id: "episode:1", learningKind: "listening", lineText: "もう帰らなきゃ", show: "Example", episodeTitle: "Episode 1",
} } as unknown as TodayPrompt;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.scope = "account-a";
  mocks.details.mockResolvedValue({ source: "savi", html: "", enriched: false, media: {} });
});
afterEach(cleanup);
function card(prompt = word) {
  const onGrade = vi.fn(), onSkip = vi.fn();
  return { ...render(<TodayReviewCard prompt={prompt} scope="account-a" busy={false} locked={false} onGrade={onGrade} onSkip={onSkip} />), onGrade, onSkip };
}
it("hides production answers and details until reveal; fetches optional details only when expanded", async () => {
  const { onGrade } = card();
  expect(screen.queryByText("帰る")).toBeNull();
  expect(screen.queryByRole("button", { name: "Good" })).toBeNull();
  expect(mocks.details).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  expect(screen.getByText("帰る")).toBeTruthy();
  expect(mocks.details).not.toHaveBeenCalled();
  const details = screen.getByText("More details").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  await waitFor(() => expect(mocks.details).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Good" }));
  expect(onGrade).toHaveBeenCalledWith(3);
});
it("requires actual listening playback, never exposes the transcript on failure, and permits skipping", async () => {
  mocks.reviewAudio.mockResolvedValue(null);
  const { onSkip, onGrade } = card(listening);
  const reveal = screen.getByRole("button", { name: "Show answer" }) as HTMLButtonElement;
  expect(reveal.disabled).toBe(true);
  expect(screen.queryByText("もう帰らなきゃ")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Play original audio" }));
  await screen.findByText("Original audio is unavailable. Retry or skip this item.");
  expect(reveal.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Skip without grading" }));
  expect(onSkip).toHaveBeenCalledTimes(1);
  expect(onGrade).not.toHaveBeenCalled();
});
it("uses the native-capable clip factory and disposes playback and blob URLs on leaving", async () => {
  const player = Object.assign(new EventTarget(), { currentTime: 0, load: vi.fn(), play: vi.fn().mockResolvedValue(undefined), pause: vi.fn() });
  mocks.reviewAudio.mockResolvedValue({ url: "blob:clip", startMs: 1000, endMs: 2500, revoke: mocks.revoke });
  mocks.create.mockReturnValue(player);
  const { unmount } = card(listening);
  fireEvent.click(screen.getByRole("button", { name: "Play original audio" }));
  await waitFor(() => expect(player.load).toHaveBeenCalled());
  expect(mocks.create).toHaveBeenCalledWith("blob:clip", { startMs: 1000, endMs: 2500 });
  act(() => player.dispatchEvent(new Event("loadedmetadata")));
  expect(player.currentTime).toBe(1);
  act(() => player.dispatchEvent(new Event("playing")));
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  expect(screen.getByText("もう帰らなきゃ")).toBeTruthy();
  unmount();
  expect(mocks.dispose).toHaveBeenLastCalledWith(player);
  expect(mocks.revoke).toHaveBeenCalledTimes(1);
});
it("discards audio resolved after leaving without starting it", async () => {
  let resolve!: (v: unknown) => void;
  mocks.reviewAudio.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const { unmount } = card(listening);
  fireEvent.click(screen.getByRole("button", { name: "Play original audio" }));
  unmount();
  await act(async () => resolve({ url: "blob:late", revoke: mocks.revoke }));
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.revoke).toHaveBeenCalledTimes(1);
});
it("continues sibling meaning grades from the same revealed recall", () => {
  const senses = [word.sense, { ...word.sense, senseKey: "return", gloss: "return" }];
  card({ ...word, card: { ...word.card, direction: "comprehension" }, sense: senses[1],
    answer: senses[1].gloss, recallSenses: senses, continueRevealed: true });
  expect(screen.queryByRole("button", { name: "Show answer" })).toBeNull();
  expect(screen.getByRole("list", { name: "Meanings from this recall" }).textContent).toContain("go home");
  expect(screen.getByRole("button", { name: "Good" })).toBeTruthy();
});
