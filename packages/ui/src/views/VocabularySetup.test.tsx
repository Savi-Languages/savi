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
import { ApiError } from "../lib/api";
import { configureVocabularyImport } from "../lib/vocabularySetup";
import {
  refreshAnkiKnowledge,
  useAnkiKnowledgeStatus,
} from "../lib/ankiKnowledge";
import VocabularySetup from "./VocabularySetup";

vi.mock("../lib/ankiKnowledge", () => ({
  useAnkiKnowledgeStatus: vi.fn(() => ({ state: "idle", note: "Local only" })),
  refreshAnkiKnowledge: vi.fn(),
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

it("describes account reads and retention before opening a file", () => {
  render(<VocabularySetup />);
  click(/Import from Anki/);
  expect(screen.getByText(/checks your account/i)).toBeTruthy();
  expect(screen.getByText(/only the words you confirm/i)).toBeTruthy();
  expect(api.wordsBuckets).not.toHaveBeenCalled();
  expect(api.postEvents).not.toHaveBeenCalled();
});

it("keeps study evidence refresh separate from vocabulary import", () => {
  vi.mocked(useAnkiKnowledgeStatus).mockReturnValue({
    state: "ready",
    entries: 2,
    note: null,
    lastUpdatedMs: 123,
    truncated: false,
  });
  render(<VocabularySetup />);
  click(/Import from Anki/);
  click(/Refresh study history/);
  expect(refreshAnkiKnowledge).toHaveBeenCalledWith("ja", { force: true });
  expect(api.postEvents).not.toHaveBeenCalled();
  expect(api.wordsBuckets).not.toHaveBeenCalled();
  vi.mocked(useAnkiKnowledgeStatus).mockReset();
});

it("explains individual cards even when only a sibling qualifies", async () => {
  configureVocabularyImport(async () => ({
    notes: [
      {
        fields: {
          Text: "{{c1::猫}}{{c2::学校}}{{c3::本}}{{c4::水}}",
          Back: "private note data",
        },
        cards: [
          { ordinal: 0, queue: 2, reps: 2, intervalDays: 21 },
          { ordinal: 1, queue: -1, reps: 3, intervalDays: 220 },
          { ordinal: 2, queue: 2, reps: 2, intervalDays: 20 },
          { ordinal: 3, queue: 2, reps: 3, intervalDays: 200 },
        ],
      },
      note("猫", 180),
      note("春", 30),
      note("sensitive@example.invalid", 300),
    ],
  }));
  vi.mocked(api.wordsBuckets).mockResolvedValue({
    buckets: { 水: "known", 春: "word_box" },
  });
  render(<VocabularySetup />);
  choose();
  const region = await screen.findByRole("region", { name: "Import preview" });
  expect(api.wordsBuckets).toHaveBeenCalledWith("ja", true);
  expect(region.textContent).toContain("Unsupported or ineligible cards · 3");
  fireEvent.click(screen.getByText(/Review each entry/));
  const rows = screen.getAllByRole("listitem").map((el) => el.textContent);
  expect(rows).toEqual([
    expect.stringMatching(/Card 1.*猫.*Duplicate/),
    expect.stringMatching(/Card 2.*Suspended/),
    expect.stringMatching(/Card 3.*Under 21 days/),
    expect.stringMatching(/Card 4.*水.*Already known/),
    expect.stringMatching(/猫.*New.*180 days/),
    expect.stringMatching(/春.*In progress/),
    expect.stringMatching(/No Japanese target/),
  ]);
  expect(region.textContent).not.toMatch(/private note data|sensitive@/);
  expect(button(save).textContent).toBe("Mark 1 known on my account");
  click("Cancel import");
  expect(screen.queryByText(/Review each entry/)).toBeNull();
  expect(api.postEvents).not.toHaveBeenCalled();
});

it("counts saved words across an interrupted 101-word import", async () => {
  const words = Array.from({ length: 101 }, (_, i) =>
    String.fromCharCode(0x4e00 + i),
  );
  configureVocabularyImport(async () => ({
    notes: words.map((w) => note(w, 25)),
  }));
  const post = vi
    .mocked(api.postEvents)
    .mockResolvedValueOnce({ stored: 100, maxSeq: 100 })
    .mockRejectedValueOnce(Error("offline"));
  render(<VocabularySetup />);
  choose();
  await screen.findByText("New targets · 101");
  click(save);
  await screen.findByText("100 confirmed. Retry the remaining 1 word.");
  click(save);
  await act(async () => {});
  expect(screen.getByRole("status").textContent).toMatch(/101 marked known/);
  expect(post.mock.calls.map(([body]) => body.actions?.length)).toEqual([
    100, 1, 1,
  ]);
  expect(eventId(post.mock.calls[1][0].actions?.[0])).toEqual(
    eventId(post.mock.calls[2][0].actions?.[0]),
  );
});

it("checks later batches for progress on another device", async () => {
  const words = Array.from({ length: 101 }, (_, i) =>
    String.fromCharCode(0x4e00 + i),
  );
  configureVocabularyImport(async () => ({
    notes: words.map((w) => note(w, 25)),
  }));
  const post = vi.mocked(api.postEvents).mockImplementationOnce(async () => {
    vi.mocked(api.wordsBuckets).mockResolvedValue({
      buckets: { [words[100]]: "word_box" },
    });
    return { stored: 100, maxSeq: 100 };
  });
  render(<VocabularySetup />);
  choose();
  await screen.findByText("New targets · 101");
  click(save);
  await act(async () => {});
  expect(post).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("status").textContent).toMatch(/100 marked known/);
  expect(screen.getByRole("status").textContent).toMatch(/1 skipped/);
});

it("reconciles an accepted batch after losing the response", async () => {
  await preview();
  vi.mocked(api.postEvents).mockRejectedValueOnce(Error("offline"));
  click(save);
  await screen.findByText(/Retry the remaining 2 words/);
  vi.mocked(api.wordsBuckets).mockResolvedValue({
    buckets: { 雨: "known", 学校: "known" },
  });
  click(save);
  await act(async () => {});
  expect(screen.getByRole("status").textContent).toMatch(/2 confirmed/);
  expect(api.postEvents).toHaveBeenCalledTimes(1);
});

it("distinguishes an expired sign-in from an offline failure", async () => {
  await preview();
  vi.mocked(api.postEvents).mockRejectedValueOnce(
    new ApiError(401, "private backend detail"),
  );
  click(save);
  await act(async () => {});
  expect(screen.getByRole("status").textContent).toMatch(/Sign in/);
  expect(screen.queryByText(/private backend detail/)).toBeNull();
  expect(button(save).textContent).toBe("Mark 2 known on my account");
});

it("clears a preview on account switch but not a token refresh", async () => {
  await preview();
  click("雨");
  const claims = { sub: "learner", exp: Date.now() / 1000 + 600 };
  act(() => api.setToken("qa." + btoa(JSON.stringify(claims)) + ".qa"));
  expect(button(save).textContent).toBe("Mark 1 known on my account");
  act(() => api.setToken("dev:other"));
  expect(screen.queryByRole("button", { name: save })).toBeNull();
  expect(screen.queryByText("学校")).toBeNull();
  expect(api.postEvents).not.toHaveBeenCalled();
});

it("keeps a new learner out of an older preview", async () => {
  await preview();
  vi.mocked(api.wordsBuckets).mockImplementationOnce(async () => {
    api.setToken("dev:other");
    return { buckets: {} };
  });
  click(save);
  await act(async () => {});
  expect(api.postEvents).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: save })).toBeNull();
  expect(screen.queryByRole("region", { name: "Import preview" })).toBeNull();
});

it("can cancel the final account check before any writes", async () => {
  await preview();
  vi.mocked(api.wordsBuckets).mockReturnValueOnce(stalled());
  click(save);
  click("Close Starting vocabulary");
  await act(async () => {});
  expect(api.postEvents).not.toHaveBeenCalled();
});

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

it("offers a legacy full collection in both file pickers", async () => {
  render(<VocabularySetup />);
  click(/Import from Anki/);
  const input = screen.getByLabelText("Choose Anki file");
  expect(input.getAttribute("accept")).toContain(".apkg");
  fireEvent.change(input, {
    target: { files: [new File(["synthetic"], "collection.apkg")] },
  });
  await screen.findByText("New targets · 3");
  click(/Import known words/);
  expect(
    screen.getByLabelText("Import words").getAttribute("accept"),
  ).toContain(".apkg");
  expect(api.postEvents).not.toHaveBeenCalled();
});

it("excludes tracked words without treating them as known", async () => {
  vi.mocked(api.wordsBuckets).mockResolvedValue({
    buckets: { 雨: "word_box", 仕事: "new" },
  });
  render(<VocabularySetup />);
  choose();
  await screen.findByRole("region", { name: "Import preview" });
  expect(button(save).textContent).toBe("Mark 1 known on my account");
  expect(screen.getByText("Already known · 0")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "雨" })).toBeNull();
  expect(screen.queryByRole("button", { name: "仕事" })).toBeNull();
  click(save);
  await screen.findByText(/1 marked known/);
  expect(vi.mocked(api.postEvents).mock.calls[0][0].actions).toEqual([
    expect.objectContaining({ lemma: "学校" }),
  ]);
});

it("preserves progress added between preview and confirmation", async () => {
  await preview();
  vi.mocked(api.wordsBuckets).mockResolvedValue({
    buckets: { 雨: "word_box", 学校: "known" },
  });
  click(save);
  await act(async () => {});
  expect(api.postEvents).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: save })).toBeNull();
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
  await screen.findByRole("button", { name: "仕事" });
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
  vi.mocked(api.postEvents).mockImplementationOnce(async () => {
    vi.mocked(api.wordsBuckets).mockResolvedValue({
      buckets: { 雨: "known" },
    });
    return { stored: 1, maxSeq: 1 };
  });
  click(save);
  await screen.findByText("1 confirmed. Retry the remaining 1 word.");
  const push = vi.mocked(api.postEvents);
  const first = push.mock.calls[0][0].actions!;
  expect(first).toMatchObject([{ lemma: "学校" }, { lemma: "雨" }]);
  expect(screen.queryByText("雨")).toBeNull();
  expect(button(save).textContent).toBe("Mark 1 known on my account");
  click(save);
  await screen.findByText(/2 marked known/);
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
  await act(async () => {});
  expect(api.postEvents).toHaveBeenCalledTimes(1);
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
