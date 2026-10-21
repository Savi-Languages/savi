// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ save: vi.fn(), prepare: vi.fn(), load: vi.fn(), receipt: vi.fn(), discard: vi.fn(), remove: vi.fn(), prepareRemove: vi.fn() }));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/knowledgeChanges", () => ({ knowledgeRevision: () => 0, subscribeKnowledge: () => () => {} }));
vi.mock("../lib/todayReviewClient", () => ({
  todayScope: () => "account-a", pendingTodayEpisode: mocks.receipt, retryTodayEpisode: vi.fn(), discardTodayEpisode: mocks.discard,
  prepareTodayRemoval: mocks.prepareRemove, saveTodayRemoval: mocks.remove, loadToday: mocks.load, prepareTodayGrade: mocks.prepare, saveTodayGrade: mocks.save,
}));
vi.mock("./TodayReviewCard", () => ({
  todayButton: "", todayPrimaryButton: "",
  default: ({ onGrade, onRemove, busy, locked }: { onGrade: (n: number) => void; onRemove: () => void; busy: boolean; locked: boolean }) =>
    <div><button disabled={busy || locked} onClick={() => onGrade(3)}>Good</button><button disabled={busy || locked} onClick={onRemove}>Remove from review</button></div>,
}));
import TodayReview from "./TodayReview";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.receipt.mockReturnValue(null);
  mocks.load.mockResolvedValue({ cards: [{
    lemma: "帰る", direction: "comprehension", urgency: 1, senses: [{ senseKey: "home", gloss: "go home" }],
  }], items: [], pendingWords: new Set(), warnings: [] });
  mocks.prepare.mockImplementation((_scope, prompt, rating) => ({ prompt, rating, actionId: "same-id" }));
  mocks.save.mockResolvedValue("queued");
  mocks.remove.mockResolvedValue("queued");
  mocks.prepareRemove.mockImplementation((_scope, prompt) => ({ prompt, actionId: "known-id" }));
});
afterEach(cleanup);
async function start() {
  render(<TodayReview onBack={vi.fn()} />);
  await screen.findByText("1 prompt in this batch");
  fireEvent.click(screen.getByRole("button", { name: "Start review" }));
}
it("lists shows before episodes, keeps filters across reloads, and resets the episode on show changes", async () => {
  const library = [
    { id: "Alpha/10", title: "S01E10", lang: "ja" }, { id: "Alpha/2", title: "S01E02", lang: "ja" },
    { id: "Beta/1", title: "S01E01", lang: "ja" },
  ];
  const pool = { cards: [{ lemma: "帰る", direction: "comprehension", context: { source: "episode:Alpha/2:line:0" },
    senses: [{ senseKey: "home", gloss: "go home" }] }], items: [], library, pendingWords: new Set(), warnings: [], loadingSources: [] };
  mocks.load.mockResolvedValue(pool);
  render(<TodayReview onBack={vi.fn()} />);
  await screen.findByText("1 prompt in this batch");
  const show = screen.getByRole("combobox", { name: "Show" });
  const episode = screen.getByRole("combobox", { name: "Episode" });
  expect((episode as HTMLSelectElement).disabled).toBe(true);
  fireEvent.change(show, { target: { value: "Alpha" } });
  expect(within(episode).getAllByRole("option").map(o => o.textContent)).toEqual(["All episodes in this show", "S01E02", "S01E10"]);
  fireEvent.change(episode, { target: { value: '["Alpha",1,10]' } });
  expect(screen.getByText("No matching review cards in this batch.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Start review" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: /^10$/ }));
  await waitFor(() => expect((show as HTMLSelectElement).disabled).toBe(false));
  expect((show as HTMLSelectElement).value).toBe("Alpha");
  expect((episode as HTMLSelectElement).value).toBe('["Alpha",1,10]');
  fireEvent.change(show, { target: { value: "Beta" } });
  expect((episode as HTMLSelectElement).value).toBe("");
  expect(within(episode).queryByText("S01E10")).toBeNull();
  fireEvent.change(show, { target: { value: "" } });
  await screen.findByText("1 prompt in this batch");
});
it("waits for catalog metadata before offering show choices and keeps a disappeared selection scoped", async () => {
  const pool = { cards: [{ lemma: "帰る", direction: "comprehension", senses: [{ senseKey: "home", gloss: "home" }] }],
    items: [], library: [], pendingWords: new Set(), warnings: [], loadingSources: ["Recording details"] };
  let publish: (value: unknown) => void = () => {};
  mocks.load.mockImplementation(async (_scope, _lang, _mode, progress) => { publish = progress; return pool; });
  render(<TodayReview onBack={vi.fn()} />);
  await screen.findByText("1 prompt in this batch");
  const show = screen.getByRole("combobox", { name: "Show" });
  expect((show as HTMLSelectElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Start review" }) as HTMLButtonElement).disabled).toBe(false);
  act(() => publish({ ...pool, library: [{ id: "Alpha/1", title: "S01E01", lang: "ja" }], loadingSources: [] }));
  fireEvent.change(show, { target: { value: "Alpha" } });
  act(() => publish({ ...pool, loadingSources: [] }));
  expect((show as HTMLSelectElement).value).toBe("Alpha");
  expect(screen.getByText("Selected show unavailable")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Start review" }) as HTMLButtonElement).disabled).toBe(true);
});
it("distinguishes starting cards from the separate grades of a multi-meaning word", async () => {
  mocks.load.mockResolvedValue({ cards: [{ lemma: "帰る", direction: "comprehension", urgency: 1,
    senses: [{ senseKey: "home", gloss: "go home" }, { senseKey: "return", gloss: "return" }] }],
    items: [], pendingWords: new Set(), warnings: [] });
  render(<TodayReview onBack={vi.fn()} />);
  await screen.findByText("2 prompts in this batch");
  const session = screen.getByRole("region", { name: "Your next session" });
  expect(session.querySelector(".today-ready-count strong")?.textContent).toBe("1");
  expect(screen.queryByRole("group", { name: "Practice" })).toBeNull();
  expect(screen.queryByRole("radio", { name: "Producing words" })).toBeNull();
  expect(mocks.load).toHaveBeenLastCalledWith("account-a", "ja", "comprehension", expect.any(Function), 20);
  fireEvent.click(screen.getByRole("radio", { name: "10" }));
  await waitFor(() => expect(mocks.load).toHaveBeenLastCalledWith("account-a", "ja", "comprehension", expect.any(Function), 10));
});
it("locks navigation after an uncertain save and retries the original grade before advancing", async () => {
  mocks.save.mockRejectedValueOnce(Error("network"));
  await start();
  fireEvent.click(screen.getByRole("button", { name: "Good" }));
  await screen.findByRole("button", { name: "Retry saving grade" });
  expect((screen.getByRole("button", { name: "Finish session" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Remove from review" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Retry saving grade" }));
  await screen.findByText("Session complete");
  expect(mocks.prepare).toHaveBeenCalledTimes(1);
  expect(mocks.save.mock.calls[0]).toEqual(mocks.save.mock.calls[1]);
});
it("removal marks known once without a grade and ignores a double tap while saving", async () => {
  await start();
  fireEvent.click(screen.getByRole("button", { name: "Remove from review" }));
  await screen.findByText("Session complete");
  expect(mocks.remove).toHaveBeenCalledTimes(1);
  expect(mocks.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
  await waitFor(() => expect((screen.getByRole("button", { name: "Start review" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Start review" }));
  mocks.save.mockImplementationOnce(() => new Promise(() => {}));
  const good = screen.getByRole("button", { name: "Good" });
  fireEvent.click(good); fireEvent.click(good);
  expect(mocks.save).toHaveBeenCalledTimes(1);
});
it("keeps vocabulary usable when an episode receipt is unreadable", async () => {
  mocks.receipt.mockImplementationOnce(() => { throw Error("corrupt receipt"); });
  await start();
  expect(screen.getByRole("button", { name: "Good" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Stop retrying this episode grade" })).toBeTruthy();
});
it("requires an explicit local-discard confirmation without writing a new grade", async () => {
  mocks.receipt.mockReturnValue({ itemId: "episode-1" });
  render(<TodayReview onBack={vi.fn()} />);
  await screen.findByText("1 prompt in this batch");
  expect((screen.getByRole("button", { name: "Start review" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Stop retrying this episode grade" }));
  expect(mocks.discard).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm stop retrying" }));
  expect(mocks.discard).toHaveBeenCalledWith("account-a");
  expect(mocks.save).not.toHaveBeenCalled();
});

it("keeps removal retry separate from grades and locks navigation until acknowledged", async () => {
  mocks.remove.mockRejectedValueOnce(Error("lost reply"));
  await start();
  fireEvent.click(screen.getByRole("button", { name: "Remove from review" }));
  await screen.findByRole("button", { name: "Retry removal" });
  expect((screen.getByRole("button", { name: "Finish session" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Good" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Retry removal" }));
  await screen.findByText("0 reviewed · 1 removed");
  expect(mocks.remove.mock.calls[0]).toEqual(mocks.remove.mock.calls[1]);
  expect(mocks.save).not.toHaveBeenCalled();
});
it("can stop an uncertain removal without claiming it was undone or grading the target", async () => {
  mocks.remove.mockRejectedValueOnce(Error("offline"));
  await start();
  fireEvent.click(screen.getByRole("button", { name: "Remove from review" }));
  await screen.findByRole("button", { name: "Stop retrying removal" });
  fireEvent.click(screen.getByRole("button", { name: "Stop retrying removal" }));
  await screen.findByText("Removal retry stopped. Any saved knowledge and review history are kept.");
  expect(mocks.save).not.toHaveBeenCalled();
  expect(screen.queryByText("Session complete")).toBeNull();
});
