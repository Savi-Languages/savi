// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TodayPrompt } from "../lib/todayReview";
const mocks = vi.hoisted(() => ({
  details: vi.fn(), reviewAudio: vi.fn(), create: vi.fn(), dispose: vi.fn(),
  japanese: vi.fn(), sentenceMeaning: vi.fn(), lookup: vi.fn(), scope: "account-a", revoke: vi.fn(), origin: vi.fn(), audio: vi.fn(),
}));
vi.mock("../lib/todayReviewClient", () => ({ todayScope: () => mocks.scope, loadTodayDetails: mocks.details }));
vi.mock("../lib/watchReview", () => ({ reviewAudio: mocks.reviewAudio }));
vi.mock("../lib/immersion", () => ({ immersionLibrary: vi.fn() }));
vi.mock("../lib/todayOrigin", () => ({ resolveTodayOrigin: mocks.origin }));
vi.mock("../lib/todaySentenceMeaning", () => ({ loadTodaySentenceMeaning: mocks.sentenceMeaning }));
import { SidecarCache } from "../lib/encounterLine";
vi.mock("../lib/audioSource", () => ({ resolveAudioUrl: mocks.audio }));
vi.mock("../lib/playbackElement", () => ({ createPlaybackAudio: mocks.create, disposePlaybackAudio: mocks.dispose, hasNativePlayback: () => true }));
// The separate rich-card sanitizer tests own the HTML trust boundary.
vi.mock("./ReviewCardDetails", () => ({ safeCardNode: () => null }));
vi.mock("../lib/studyApi", () => ({ studyApi: () => ({ baseUrl: "http://dictionary", fetchRaw: mocks.lookup }) }));
vi.mock("../lib/japaneseDefinitions", () => ({
  lookupJapaneseDefinition: mocks.japanese,
  japaneseDefinitionUrl: (word: string) => `https://ja.wiktionary.org/wiki/${word}`,
  japaneseDefinitionSource: { name: "日本語 Wiktionary", license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/" },
}));
import TodayReviewCard from "./TodayReviewCard";
import { readTodayCardDisplay, saveTodayCardDisplay } from "../lib/todayCardDisplay";
import { TodayAudioCache } from "../lib/todayAudio";
const word: TodayPrompt = {
  owner: "word", id: "word:1", lang: "ja", target: "帰る", answer: "go home",
  card: { lemma: "帰る", direction: "production", urgency: 1, exploration: false, senses: [] },
  sense: { senseKey: "home", gloss: "go home", generated: false, urgency: 1, retrievability: .5 },
};
const listening = { ...word, owner: "episode", item: {
  id: "episode:1", learningKind: "listening", lineText: "もう帰らなきゃ", show: "Example", episodeTitle: "Episode 1",
} } as unknown as Extract<TodayPrompt, { owner: "episode" }>;
beforeEach(() => {
  vi.clearAllMocks(); const stored = new Map<string, string>(); vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
  });
  mocks.lookup.mockImplementation(async (_url, init) => ({ ok: true, json: async () => ({ tokens: [{ text: JSON.parse(init.body).text }] }) }));
  mocks.scope = "account-a";
  mocks.sentenceMeaning.mockResolvedValue({text:"I have to go home now.",source:"generated",contextual:false});
  mocks.japanese.mockResolvedValue([{ word: "帰る", pos: "動詞", glosses: ["元の場所に戻る。"] }]);
  mocks.origin.mockResolvedValue({ label: "Origin not recorded", line: null });
  mocks.details.mockResolvedValue({ source: "savi", html: "", enriched: false, media: {} });
});
afterEach(cleanup);
function card(prompt = word) {
  const onGrade = vi.fn(), onRemove = vi.fn();
  return { ...render(<TodayReviewCard prompt={prompt} scope="account-a" busy={false} locked={false} sidecars={new SidecarCache([])} onGrade={onGrade} onRemove={onRemove} />), onGrade, onRemove };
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
it("requires actual listening playback, never exposes the transcript on failure, and permits removal", async () => {
  mocks.reviewAudio.mockResolvedValue(null);
  const { onRemove, onGrade } = card(listening);
  const reveal = screen.getByRole("button", { name: "Show answer" }) as HTMLButtonElement;
  expect(reveal.disabled).toBe(true);
  expect(screen.queryByText("もう帰らなきゃ")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Play original audio" }));
  await screen.findByText("Original audio is unavailable. Try again or finish this session.");
  expect(reveal.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Remove from review" }));
  expect(onRemove).toHaveBeenCalledTimes(1);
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
  expect(screen.getByRole("region", { name: "Original sentence" }).textContent).toContain("もう帰らなきゃ");
  unmount();
  expect(mocks.dispose).toHaveBeenLastCalledWith(player);
  expect(mocks.revoke).toHaveBeenCalledTimes(1);
});
it("discards audio resolved after leaving without starting it", async () => {
  let resolve!: (v: unknown) => void;
  mocks.reviewAudio.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const { unmount } = card(listening);
  fireEvent.click(screen.getByRole("button", { name: "Play original audio" }));
  await waitFor(() => expect(mocks.reviewAudio).toHaveBeenCalled());
  unmount();
  await act(async () => resolve({ url: "blob:late", revoke: mocks.revoke }));
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.revoke).toHaveBeenCalledTimes(1);
});
it("reuses a resolved fallback recording for replay without downloading it again", async () => {
  const player = Object.assign(new EventTarget(), { currentTime: 0, load: vi.fn(), play: vi.fn().mockResolvedValue(undefined), pause: vi.fn(), removeAttribute: vi.fn() });
  mocks.reviewAudio.mockResolvedValue({ url: "blob:clip", startMs: 1000, endMs: 2500, revoke: mocks.revoke });
  mocks.create.mockReturnValue(player);
  const { unmount } = card(listening);
  fireEvent.click(screen.getByRole("button", { name: "Play original audio" }));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
  act(() => player.dispatchEvent(new Event("playing")));
  act(() => player.dispatchEvent(new Event("ended")));
  fireEvent.click(screen.getByRole("button", { name: "Play original audio" }));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
  expect(mocks.reviewAudio).toHaveBeenCalledTimes(1);
  expect(mocks.revoke).not.toHaveBeenCalled();
  unmount(); expect(mocks.revoke).toHaveBeenCalledTimes(1);
});
it("falls back to original recording audio when range preparation fails", async () => {
  const prepare = vi.spyOn(TodayAudioCache.prototype, "prepare").mockRejectedValue(Error("range response without Content-Range"));
  const episode = { id: "remote" };
  mocks.origin.mockResolvedValue({ label: "Origin", line: { text: "帰る。", episode, startMs: 1000, endMs: 2500 } });
  mocks.audio.mockResolvedValue({ url: "blob:full", revoke: mocks.revoke });
  const player = Object.assign(new EventTarget(), { currentTime: 0, load: vi.fn(), pause: vi.fn() });
  mocks.create.mockReturnValue(player);
  const { unmount } = card(listening);
  await waitFor(() => expect(prepare).toHaveBeenCalled());
  expect(mocks.audio).not.toHaveBeenCalled(); // prefetch failure must not download a full recording
  fireEvent.click(screen.getByRole("button", { name: "Play original audio" }));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledWith("blob:full", { startMs: 1000, endMs: 2500 }));
  unmount(); prepare.mockRestore();
});
it("continues sibling meaning grades from the same revealed recall", () => {
  const senses = [word.sense, { ...word.sense, senseKey: "return", gloss: "return" }];
  card({ ...word, card: { ...word.card, direction: "comprehension" }, sense: senses[1],
    answer: senses[1].gloss, recallSenses: senses, continueRevealed: true });
  expect(screen.queryByRole("button", { name: "Show answer" })).toBeNull();
  expect(screen.getByRole("list", { name: "Meanings from this recall" }).textContent).toContain("go home");
  expect(screen.getByRole("button", { name: "Good" })).toBeTruthy();
});

it("shows the word origin and plays its full sentence, revealing the sentence on the back only", async () => {
  const episode = { id: "example" };
  mocks.origin.mockResolvedValue({ label: "Origin show · Episode 2", line: { text: "彼はもう帰らなきゃ。", episode, startMs: 1200, endMs: 3500 } });
  mocks.audio.mockResolvedValue({ url: "blob:sentence" });
  const player = Object.assign(new EventTarget(), { currentTime: 0, load: vi.fn(), pause: vi.fn() });
  mocks.create.mockReturnValue(player);
  card({ ...word, card: { ...word.card, direction: "comprehension" } });
  await screen.findByText("Origin show · Episode 2");
  expect(screen.queryByText("彼はもう帰らなきゃ。")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Play original audio" }));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledWith("blob:sentence", { startMs: 1200, endMs: 3500 }));
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  expect(screen.getByRole("region", { name: "Original sentence" }).textContent).toContain("彼はもう帰らなきゃ。");
});
it("hides original sentence and audio for production until the answer is revealed", async () => {
  mocks.origin.mockResolvedValue({ label: "Origin show", line: { text: "もう帰る。", episode: {}, startMs: 1, endMs: 2 } });
  card();
  await screen.findByText("Origin show");
  expect(screen.queryByText("もう帰る。")).toBeNull();
  expect(screen.queryByRole("button", { name: "Play original audio" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  expect(screen.getByRole("region", { name: "Original sentence" }).textContent).toContain("もう帰る。");
  expect(screen.getByRole("button", { name: "Play original audio" })).toBeTruthy();
});
it("ignores an origin that resolves after the account changes", async () => {
  let resolve!: (value: unknown) => void;
  mocks.origin.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  card();
  mocks.scope = "account-b";
  await act(async () => resolve({ label: "Private old show", line: { text: "Private old sentence" } }));
  expect(screen.queryByText("Private old show")).toBeNull();
  expect(screen.queryByText("Private old sentence")).toBeNull();
});

it("uses shared preferences without card settings and keeps lookups behind reveal", async () => {
  const prefs = readTodayCardDisplay("account-a");
  saveTodayCardDisplay("account-a", { ...prefs, front: { ...prefs.front, sentence: true }, back: { ...prefs.back, sentence: false } });
  mocks.origin.mockResolvedValue({ label: "Origin show", line: { text: "もう帰る。", episode: {}, startMs: 1, endMs: 2 } });
  const { unmount } = card({ ...word, card: { ...word.card, direction: "comprehension" } });
  await screen.findByText("Origin show");
  expect(screen.queryByText("Card display")).toBeNull();
  expect(screen.getByRole("region", { name: "Original sentence hint" }).textContent).toContain("もう帰る。");
  expect(screen.queryByRole("button", { name: /Look up/ })).toBeNull();
  expect(mocks.lookup).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  expect(screen.queryByRole("region", { name: "Original sentence" })).toBeNull();
  unmount();
  card(); // Production still ignores the shared front hint.
  await screen.findByText("Origin show");
  expect(screen.queryByRole("region", { name: "Original sentence hint" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Play original audio" })).toBeNull();
});

it("preserves non-Japanese sentences without offering unsupported dictionary or AI controls", async () => {
  mocks.origin.mockResolvedValue({ label: "Origin show", line: { text: "Voy a casa.", episode: {}, startMs: 1, endMs: 2 } });
  card({ ...word, lang: "es", target: "casa", answer: "house" });
  await screen.findByText("Origin show");
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  expect(screen.getByRole("region", { name: "Original sentence" }).textContent).toContain("Voy a casa.");
  expect(screen.queryByText("More details")).toBeNull();
  expect(screen.queryByLabelText("Kanji and mnemonics")).toBeNull();
  expect(mocks.lookup).not.toHaveBeenCalled();
  expect(mocks.details).not.toHaveBeenCalled();
});

it("loads opted-in Japanese definitions only after reveal and keeps grading available on failure", async () => {
  const prefs = readTodayCardDisplay("account-a");
  saveTodayCardDisplay("account-a", { ...prefs, back: { ...prefs.back, japaneseDefinition: true } });
  mocks.japanese.mockRejectedValueOnce(Error("unavailable"));
  const { onGrade } = card();
  expect(mocks.japanese).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  const retry = await screen.findByRole("button", { name: "Retry definition" });
  expect((screen.getByRole("button", { name: "Good" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(retry);
  await screen.findByText("元の場所に戻る。");
  expect(mocks.japanese).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Good" }));
  expect(onGrade).toHaveBeenCalledWith(3);
});
it("does not fetch Japanese definitions when off or for other languages", () => {
  const first = card();
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  expect(mocks.japanese).not.toHaveBeenCalled();
  first.unmount();
  const prefs = readTodayCardDisplay("account-a");
  saveTodayCardDisplay("account-a", { ...prefs, back: { ...prefs.back, japaneseDefinition: true } });
  card({ ...word, lang: "es", target: "casa" });
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  expect(mocks.japanese).not.toHaveBeenCalled();
});

it("translates the full vocabulary encounter only after reveal, independently of the sentence display", async () => {
  mocks.origin.mockResolvedValue({ label: "Origin", line: { text: "もう帰らなきゃ。", episode: {}, startMs: 1, endMs: 2 } });
  const display = readTodayCardDisplay("account-a"); display.back.sentence = false;
  saveTodayCardDisplay("account-a", display);
  card(); await screen.findByText("Origin");
  expect(mocks.sentenceMeaning).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  await screen.findByText("I have to go home now.");
  expect(mocks.sentenceMeaning).toHaveBeenCalledWith("account-a", "ja", "もう帰らなきゃ。", expect.any(Object));
  expect(screen.queryByRole("region", { name: "Original sentence" })).toBeNull();
  expect(screen.getByText("Machine translation · surrounding dialogue unavailable")).toBeTruthy();
});
it("uses the episode's saved sentence and lets grading continue after translation failure", async () => {
  mocks.sentenceMeaning.mockRejectedValueOnce(Error("offline"));
  const episode = { ...listening, item: { ...listening.item, learningKind: "vocabulary" } } as TodayPrompt;
  const { onGrade } = card(episode);
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  await screen.findByText("Sentence meaning is unavailable. You can keep reviewing.");
  expect(mocks.sentenceMeaning).toHaveBeenCalledWith("account-a", "ja", "もう帰らなきゃ", expect.any(Object));
  fireEvent.click(screen.getByRole("button", { name: "Good" })); expect(onGrade).toHaveBeenCalledWith(3);
  fireEvent.click(screen.getByRole("button", { name: "Retry sentence meaning" }));
  await screen.findByText("I have to go home now.");
});
it("does not invent a sentence from a vocabulary word, or load when the option is off", async () => {
  const view = card(); fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  await screen.findByText("No original sentence was saved for this card.");
  expect(mocks.sentenceMeaning).not.toHaveBeenCalled(); view.unmount();
  const display = readTodayCardDisplay("account-a"); display.back.sentenceMeaning = false;
  saveTodayCardDisplay("account-a", display);
  mocks.origin.mockResolvedValue({ label: "Origin", line: { text: "もう帰る。", episode: {}, startMs: 1, endMs: 2 } });
  card(); await screen.findByText("Origin");
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  expect(screen.queryByRole("region", { name: "Sentence meaning" })).toBeNull();
  expect(mocks.sentenceMeaning).not.toHaveBeenCalled();
});
