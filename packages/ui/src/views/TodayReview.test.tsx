// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ save: vi.fn(), prepare: vi.fn(), load: vi.fn(), receipt: vi.fn(), discard: vi.fn() }));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/knowledgeChanges", () => ({ knowledgeRevision: () => 0, subscribeKnowledge: () => () => {} }));
vi.mock("../lib/todayReviewClient", () => ({
  todayScope: () => "account-a", pendingTodayEpisode: mocks.receipt, retryTodayEpisode: vi.fn(), discardTodayEpisode: mocks.discard,
  loadToday: mocks.load, prepareTodayGrade: mocks.prepare, saveTodayGrade: mocks.save,
}));
vi.mock("./TodayReviewCard", () => ({
  todayButton: "", todayPrimaryButton: "",
  default: ({ onGrade, onSkip, busy, locked }: { onGrade: (n: number) => void; onSkip: () => void; busy: boolean; locked: boolean }) =>
    <div><button disabled={busy || locked} onClick={() => onGrade(3)}>Good</button><button disabled={busy || locked} onClick={onSkip}>Skip without grading</button></div>,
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
});
afterEach(cleanup);
async function start() {
  render(<TodayReview onBack={vi.fn()} />);
  await screen.findByText("1 prompts in this batch");
  fireEvent.click(screen.getByRole("button", { name: "Start review" }));
}
it("locks navigation after an uncertain save and retries the original grade before advancing", async () => {
  mocks.save.mockRejectedValueOnce(Error("network"));
  await start();
  fireEvent.click(screen.getByRole("button", { name: "Good" }));
  await screen.findByRole("button", { name: "Retry saving grade" });
  expect((screen.getByRole("button", { name: "Finish session" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Skip without grading" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Retry saving grade" }));
  await screen.findByText("Session complete");
  expect(mocks.prepare).toHaveBeenCalledTimes(1);
  expect(mocks.save.mock.calls[0]).toEqual(mocks.save.mock.calls[1]);
});
it("does not write when skipping or finishing and ignores a double tap while saving", async () => {
  await start();
  fireEvent.click(screen.getByRole("button", { name: "Skip without grading" }));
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
  await screen.findByText("1 prompts in this batch");
  expect((screen.getByRole("button", { name: "Start review" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Stop retrying this episode grade" }));
  expect(mocks.discard).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm stop retrying" }));
  expect(mocks.discard).toHaveBeenCalledWith("account-a");
  expect(mocks.save).not.toHaveBeenCalled();
});
