// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { api } from "../lib/instances";
import { configureVocabularyImport } from "../lib/vocabularySetup";
import VocabularySetup from "./VocabularySetup";

vi.mock("../lib/ankiKnowledge", () => ({
  useAnkiKnowledgeStatus: () => ({ state: "idle", note: "Local only" }),
}));

const note = (Front: string, intervalDays: number) => ({
  fields: { Front: "<b>" + Front + "</b>" },
  cards: [{ intervalDays, queue: 2, reps: 4 }],
});
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const save = /known on my account/;

function eventId(action: unknown) {
  if (
    !action ||
    typeof action !== "object" ||
    !("id" in action) ||
    typeof action.id !== "string" ||
    !action.id
  )
    throw Error("Expected a word event with an ID");
  return action.id;
}

beforeEach(() => {
  api.setToken("dev:learner");
  vi.spyOn(api, "wordsBuckets").mockResolvedValue({ buckets: {} });
  vi.spyOn(api, "wordsList").mockResolvedValue({
    total: 0,
    offset: 0,
    limit: 200,
    generatedAt: 1,
    words: [],
  });
  vi.spyOn(api, "postEvents").mockResolvedValue({ stored: 1, maxSeq: 1 });
  configureVocabularyImport(async () => ({
    notes: [note("雨", 180), note("学校", 210), note("仕事", 21)],
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  api.setToken("");
  vi.restoreAllMocks();
});

function stalled(): Promise<never> {
  return new Promise(() => {
    // A native request can stay pending after losing connectivity.
  });
}

function choose() {
  click(/Import from Anki/);
  fireEvent.change(screen.getByLabelText("Choose Anki file"), {
    target: { files: [new File(["synthetic"], "example.colpkg")] },
  });
}

async function preview() {
  render(<VocabularySetup />);
  choose();
  await screen.findByText("180+ days (2)");
}

it("explains unsupported input without exposing file contents", async () => {
  const read = vi.fn().mockRejectedValue(Error("untrusted parser output"));
  configureVocabularyImport(read);
  render(<VocabularySetup />);
  choose();
  await screen.findByText(/Export a full Anki collection without media/);
  expect(screen.queryByText(/untrusted parser output/)).toBeNull();
  expect(screen.queryByRole("button", { name: save })).toBeNull();
  expect(api.wordsBuckets).not.toHaveBeenCalled();
  expect(api.postEvents).not.toHaveBeenCalled();
});

it("explains the size limit instead of retrying a large list", async () => {
  render(<VocabularySetup />);
  click(/Import from Anki/);
  const file = new File(["synthetic"], "list.txt");
  Object.defineProperty(file, "size", { value: 1000001 });
  fireEvent.change(screen.getByLabelText("Choose Anki file"), {
    target: { files: [file] },
  });
  await screen.findByText(/word list under 1 MB/);
  expect(screen.queryByText("Retry preview")).toBeNull();
  expect(api.wordsBuckets).not.toHaveBeenCalled();
  expect(api.postEvents).not.toHaveBeenCalled();
});

it("rejects an individual deck before opening a reader", async () => {
  const read = vi.fn().mockRejectedValue(Error("wrong format"));
  configureVocabularyImport(read);
  render(<VocabularySetup />);
  click(/Import from Anki/);
  fireEvent.change(screen.getByLabelText("Choose Anki file"), {
    target: { files: [new File(["synthetic"], "deck.apkg")] },
  });
  await screen.findByText(/full Anki collection or a .txt/);
  expect(read).not.toHaveBeenCalled();
  expect(api.postEvents).not.toHaveBeenCalled();
});

it("retries an interrupted preview using the same local file", async () => {
  vi.mocked(api.wordsList).mockRejectedValueOnce(Error("offline"));
  render(<VocabularySetup />);
  choose();
  await screen.findByText("Retry preview");
  expect(screen.queryByRole("region", { name: "Import preview" })).toBeNull();
  expect(api.postEvents).not.toHaveBeenCalled();
  click("Retry preview");
  await screen.findByText("New targets · 3");
  expect(button(save).textContent).toBe("Mark 2 known on my account");
  expect(api.postEvents).not.toHaveBeenCalled();
});

it("cancels a delayed preview without changing the next one", async () => {
  let release!: () => void;
  let first!: AbortSignal;
  const old = new Promise<void>((resolve) => {
    release = resolve;
  });
  configureVocabularyImport(async (_, signal) => {
    first = signal;
    await old;
    return { notes: [note("雨", 180)] };
  });
  render(<VocabularySetup />);
  choose();
  click("Close Starting vocabulary");
  expect(first.aborted).toBe(true);
  configureVocabularyImport(async () => ({ notes: [note("仕事", 21)] }));
  choose();
  await screen.findByText("仕事");
  await act(async () => release());
  expect(screen.queryByText("雨")).toBeNull();
  expect(button("仕事").getAttribute("aria-pressed")).toBe("true");
  expect(api.wordsBuckets).toHaveBeenCalledTimes(1);
  expect(api.postEvents).not.toHaveBeenCalled();
});

it("remembers choices across pages and resets the page on filter", async () => {
  const words = Array.from({ length: 31 }, (_, i) =>
    String.fromCharCode(0x4e00 + i),
  );
  configureVocabularyImport(async () => ({
    notes: words.map((word, i) => note(word, i < 2 ? 180 : 21)),
  }));
  render(<VocabularySetup />);
  choose();
  await screen.findByText("21+ days (31)");
  click(/21\+ days/);
  click("Clear all");
  click(words[0]);
  click("Next");
  click(words[30]);
  expect(button(save).textContent).toBe("Mark 2 known on my account");
  click(/180\+ days/);
  expect(button(save).textContent).toBe("Mark 1 known on my account");
  click(/21\+ days/);
  expect(button(words[0]).getAttribute("aria-pressed")).toBe("true");
  click("Next");
  expect(button(words[30]).getAttribute("aria-pressed")).toBe("true");
  click("Previous");
  click(words[0]);
  click(save);
  await screen.findByText(/1 marked known/);
  expect(vi.mocked(api.postEvents).mock.calls[0][0].actions).toEqual([
    expect.objectContaining({ lemma: words[30] }),
  ]);
});

it("only retries unconfirmed words with their original IDs", async () => {
  await preview();
  vi.mocked(api.wordsBuckets).mockResolvedValue({
    buckets: { 雨: "known" },
  });
  click(save);
  await screen.findByText("1 confirmed. Retry the remaining 1 word.");
  const push = vi.mocked(api.postEvents);
  const first = push.mock.calls[0][0].actions!;
  expect(first).toMatchObject([{ lemma: "学校" }, { lemma: "雨" }]);
  expect(screen.queryByText("雨")).toBeNull();
  expect(button(save).textContent).toBe("Mark 1 known on my account");
  click(save);
  await screen.findByText(/1 marked known/);
  expect(push.mock.calls[1][0].actions).toEqual([
    expect.objectContaining({ lemma: "学校", id: eventId(first[0]) }),
  ]);
});

it("leaves a cancelled save closed when a late reply arrives", async () => {
  await preview();
  let finish!: () => void;
  const posted = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(api.postEvents).mockImplementationOnce(async () => {
    await posted;
    return { stored: 2, maxSeq: 2 };
  });
  click(save);
  click("Close Starting vocabulary");
  choose();
  await screen.findByText("New targets · 3");
  await act(async () => finish());
  expect(button(save).textContent).toBe("Mark 2 known on my account");
  expect(api.postEvents).toHaveBeenCalledTimes(1);
});

it("allows retry after a stalled lookup", async () => {
  vi.useFakeTimers();
  vi.mocked(api.wordsBuckets).mockReturnValueOnce(stalled());
  render(<VocabularySetup />);
  choose();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15001);
  });
  expect(button("Retry preview")).toBeTruthy();
  vi.useRealTimers();
  click("Retry preview");
  await screen.findByText("New targets · 3");
  expect(api.postEvents).not.toHaveBeenCalled();
});

it("allows a safe retry when a save is never acknowledged", async () => {
  await preview();
  click("雨");
  vi.useFakeTimers();
  const push = vi.mocked(api.postEvents).mockReturnValueOnce(stalled());
  click(save);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15001);
  });
  expect(screen.getByText(/Retry the remaining/)).toBeTruthy();
  vi.useRealTimers();
  click(save);
  await screen.findByText(/1 marked known/);
  expect(eventId(push.mock.calls[1][0].actions?.[0])).toBe(
    eventId(push.mock.calls[0][0].actions?.[0]),
  );
});

it("keeps rejected words unchecked when changing maturity", async () => {
  await preview();
  click("雨");
  click(/180\+ days/);
  expect(button("雨").getAttribute("aria-pressed")).toBe("false");
  click(/21\+ days/);
  expect(button("雨").getAttribute("aria-pressed")).toBe("false");
  click("仕事");
  click(/180\+ days/);
  click(/21\+ days/);
  expect(button("仕事").getAttribute("aria-pressed")).toBe("false");
  expect(button(save).textContent).toBe("Mark 1 known on my account");
  click(save);
  await screen.findByText(/1 marked known/);
  expect(api.postEvents).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.postEvents).mock.calls[0][0].actions).toEqual([
    expect.objectContaining({ lemma: "学校", kind: "marked_known" }),
  ]);
});

it("can clear an entire small preview before selecting one word", async () => {
  await preview();
  click("Clear all");
  click(/21\+ days/);
  expect(button(save).hasAttribute("disabled")).toBe(true);
  click("仕事");
  click(/180\+ days/);
  expect(button(save).hasAttribute("disabled")).toBe(true);
  click(/21\+ days/);
  expect(button(save).textContent).toBe("Mark 1 known on my account");
  expect(api.postEvents).not.toHaveBeenCalled();
});

it("never submits selections outside the current maturity", async () => {
  await preview();
  click(/21\+ days/);
  click("雨");
  click(/180\+ days/);
  expect(button(save).textContent).toBe("Mark 1 known on my account");
  click(save);
  await screen.findByText(/1 marked known/);
  expect(vi.mocked(api.postEvents).mock.calls[0][0].actions).toEqual([
    expect.objectContaining({ lemma: "学校" }),
  ]);
});
