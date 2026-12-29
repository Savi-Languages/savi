// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  regenerate: vi.fn(),
  answer: vi.fn(),
}));
vi.mock("../lib/readerAssistant", () => ({ readerAnswer: mocks.answer }));
vi.mock("../lib/reviewCard", async (original) => ({
  ...(await original<typeof import("../lib/reviewCard")>()),
  loadReviewCard: mocks.load,
  regenerateReviewCard: mocks.regenerate,
}));
vi.mock("../lib/watchReview", () => ({ watchReviewRequest: async () => ({}) }));
import ReviewCardDetails from "./ReviewCardDetails";
import ReviewDetailsSheet from "./ReviewDetailsSheet";
import ReaderQuestions from "./ReaderQuestions";
import { readCardDisplay } from "../lib/reviewCard";
import type { WatchReviewItem } from "../lib/watchReview";
import { api } from "../lib/instances";
const item = {
  id: "one",
  lang: "ja",
  focus: "著しい",
  lineText: "著しく低下した",
  meaning: "marked",
  episodeId: "ep",
} as WatchReviewItem;
const dictionary = {
  html: '<div class="reading">いちじるしい</div>',
  source: "savi" as const,
  enriched: false,
  media: {},
};
const enriched = {
  ...dictionary,
  enriched: true,
  html:
    '<div class="section"><div class="section-title">In ' +
    "Context</div><p>A marked decrease.</p></div>",
};
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it(
  "loads dictionary details without " +
    "requesting AI until Generate is clicked",
  async () => {
    let finish!: (value: typeof dictionary) => void;
    mocks.load.mockResolvedValueOnce(dictionary).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(
      <ReviewCardDetails
        item={item}
        display={{ ...readCardDisplay(), context: false }}
      />,
    );
    const generate = await screen.findByRole("button", {
      name: "Generate AI details",
    });
    expect(mocks.load.mock.calls).toEqual([[item]]);
    expect(screen.queryByText(/AI is generating/)).toBeNull();
    fireEvent.click(generate);
    fireEvent.click(generate);
    expect(mocks.load).toHaveBeenCalledTimes(2);
    expect(mocks.load).toHaveBeenLastCalledWith(item, true);
    expect(screen.getByRole("status").textContent).toContain(
      "AI is generating",
    );
    await act(async () => finish(enriched));
    expect(screen.queryByRole("status")).toBeNull();
    rerender(<ReviewCardDetails item={item} display={readCardDisplay()} />);
    expect(screen.getByText("A marked decrease.")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Generate AI details" }),
    ).toBeNull();
  },
);
it(
  "shows one generation action when " + "the prompt editor is visible",
  async () => {
    mocks.load.mockResolvedValueOnce(dictionary);
    render(<ReviewCardDetails item={item} display={readCardDisplay()} />);
    expect(
      await screen.findByRole("button", {
        name: "Generate explanation with AI",
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Generate AI details" }),
    ).toBeNull();
  },
);

it(
  "clears a parent generation error " + "when prompt regeneration succeeds",
  async () => {
    mocks.load
      .mockResolvedValueOnce(dictionary)
      .mockRejectedValueOnce(Error("Provider unavailable"))
      .mockResolvedValueOnce(enriched);
    const { rerender } = render(
      <ReviewCardDetails
        item={item}
        display={{ ...readCardDisplay(), context: false }}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Generate AI details" }),
    );
    await screen.findByRole("alert");
    rerender(<ReviewCardDetails item={item} display={readCardDisplay()} />);
    const quick = await screen.findByRole("button", {
      name: "Generate explanation with AI",
    });
    fireEvent.click(quick);
    await screen.findByText(/Explanation generated/);
    expect(screen.queryByRole("alert")).toBeNull();
  },
);
it.each(["rejection", "unenriched"])(
  "allows explicit retry after %s without automatic retries",
  async (failure) => {
    mocks.load.mockResolvedValueOnce(dictionary);
    if (failure === "rejection")
      mocks.load.mockRejectedValueOnce(Error("Provider unavailable"));
    else mocks.load.mockResolvedValueOnce(dictionary);
    mocks.load.mockResolvedValueOnce(enriched);
    render(
      <ReviewCardDetails
        item={item}
        display={{ ...readCardDisplay(), context: false }}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Generate AI details" }),
    );
    const retry = await screen.findByRole("button", {
      name: "Retry AI details",
    });
    expect(screen.getByText("いちじるしい")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "could not generate",
    );
    expect(mocks.load).toHaveBeenCalledTimes(2);
    fireEvent.click(retry);
    await act(async () => {});
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mocks.load).toHaveBeenCalledTimes(3);
  },
);
it("displays saved AI details without generating again", async () => {
  mocks.load.mockResolvedValue(enriched);
  render(<ReviewCardDetails item={item} display={readCardDisplay()} />);
  await screen.findByText("A marked decrease.");
  expect(mocks.load.mock.calls).toEqual([[item]]);
});
it(
  "ignores an old generation result " + "after moving to another card",
  async () => {
    let finish!: (value: typeof dictionary) => void;
    mocks.load
      .mockResolvedValueOnce(dictionary)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce({
        ...dictionary,
        html: '<div class="reading">つぎ</div>',
      });
    const { rerender } = render(
      <ReviewCardDetails
        item={item}
        display={{ ...readCardDisplay(), context: false }}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Generate AI details" }),
    );
    rerender(
      <ReviewCardDetails
        item={{ ...item, id: "two", focus: "次" }}
        display={{ ...readCardDisplay(), context: false }}
      />,
    );
    await screen.findByText("つぎ");
    await act(async () => finish(enriched));
    expect(screen.queryByText("A marked decrease.")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Generate AI details" }),
    ).toBeTruthy();
  },
);

it("only labels an explanation after card details exist", async () => {
  mocks.load.mockResolvedValueOnce(dictionary).mockResolvedValueOnce(enriched);
  render(
    <ReviewCardDetails item={item} episodeCard display={readCardDisplay()} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Card details" }));
  expect(screen.queryByText("In-context explanation")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Generate AI details" }));
  await screen.findByText("A marked decrease.");
  expect(screen.getByText("In-context explanation")).toBeTruthy();
});

const episodeCard = (id: string) => (
  <ReviewCardDetails
    item={{
      ...item,
      id,
      episodeTitle: "Episode 1",
      context: ["Before", "After"],
    }}
    episodeCard
    display={readCardDisplay()}
  />
);
async function showFollowUp() {
  fireEvent.click(await screen.findByRole("button", { name: "Card details" }));
  fireEvent.click(screen.getByRole("button", { name: "Ask a follow-up" }));
  return screen.getByRole("textbox") as HTMLTextAreaElement;
}
function closeFollowUp() {
  fireEvent.click(
    screen.getByRole("button", { name: "Close Ask a follow-up" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Close Card details" }));
}
it("keeps the conversation and draft when reopening this card", async () => {
  mocks.load.mockResolvedValue(dictionary);
  render(episodeCard("first"));
  const input = await showFollowUp();
  fireEvent.click(screen.getByRole("button", { name: "How do I read it?" }));
  await screen.findByText("How do I read it?", { selector: "p" });
  fireEvent.change(input, { target: { value: "Another example?" } });
  closeFollowUp();
  expect(screen.queryByRole("dialog")).toBeNull();
  const reopened = await showFollowUp();
  expect(reopened.value).toBe("Another example?");
  expect(screen.getByRole("log").textContent).toContain("いちじるしい");
});
it("sends the spoken form without borrowing a reading", async () => {
  mocks.answer.mockResolvedValueOnce("A past tense form.");
  render(
    <ReviewDetailsSheet
      open
      close={vi.fn()}
      display={readCardDisplay()}
      lang="ja"
      word="食べる"
      surface="食べた"
      reading="たべる"
      source="Episode"
      sentence="昨日食べた。"
      context={"Before\n昨日食べた。\nAfter"}
      meaning="to eat"
    >
      <span>Details</span>
    </ReviewDetailsSheet>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ask a follow-up" }));
  expect(screen.queryByText("たべる")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "How do I read it?" }));
  await screen.findByText("A past tense form.");
  expect(mocks.answer.mock.calls.at(-1)?.[1]).toMatchObject({
    selected: "食べた",
    headword: "食べる",
    sentence: "昨日食べた。",
    context: "Before\n昨日食べた。\nAfter",
  });
});
it("asks about the exact inflection highlighted on the card", async () => {
  mocks.answer.mockResolvedValueOnce("A past tense form.");
  render(
    <ReviewDetailsSheet
      open
      close={vi.fn()}
      display={readCardDisplay()}
      lang="es"
      word="comer"
      surface="comí"
      source="Episode"
      sentence="Comí ayer."
      meaning="to eat"
    >
      <span>Details</span>
    </ReviewDetailsSheet>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ask a follow-up" }));
  fireEvent.click(screen.getByRole("button", { name: "Another example" }));
  await screen.findByText("A past tense form.");
  expect(mocks.answer.mock.calls.at(-1)?.[1]).toMatchObject({
    selected: "Comí",
    offset: 0,
    headword: "comer",
    sentence: "Comí ayer.",
  });
});
it.each([{ offset: 2 }, { context: "New passage" }, { lang: "zh" }])(
  "isolates a pending question when the selection changes %#",
  async (change) => {
    let finish!: (answer: string) => void;
    mocks.answer.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const input = {
      sentence: "雨、雨。",
      lang: "ja",
      context: "First passage",
      selected: "雨",
      offset: 0,
    };
    const { rerender } = render(<ReaderQuestions notes="" input={input} />);
    fireEvent.click(screen.getByText("Ask a follow-up"));
    fireEvent.click(screen.getByRole("button", { name: "Another example" }));
    await screen.findByRole("status");
    rerender(<ReaderQuestions notes="" input={{ ...input, ...change }} />);
    await act(async () => finish("Previous answer."));
    fireEvent.click(screen.getByText("Ask a follow-up"));
    expect(screen.getByRole("log").textContent).toBe("");
    expect(screen.queryByText("Previous answer.")).toBeNull();
    mocks.answer.mockResolvedValueOnce("Current answer.");
    fireEvent.click(screen.getByRole("button", { name: "Another example" }));
    await screen.findByText("Current answer.");
    expect(mocks.answer.mock.calls[1][2]).toEqual([]);
    expect(mocks.answer.mock.calls[1][1]).toEqual({ ...input, ...change });
  },
);
it("keeps even identical lines on separate cards private", async () => {
  mocks.load.mockResolvedValue(dictionary);
  const { rerender } = render(episodeCard("first"));
  const input = await showFollowUp();
  fireEvent.change(input, { target: { value: "First card only" } });
  closeFollowUp();
  rerender(episodeCard("second"));
  expect((await showFollowUp()).value).toBe("");
  expect(screen.getByRole("log").textContent).toBe("");
});
it("isolates a draft when another account opens the same card", async () => {
  const previous = api.token;
  try {
    api.setToken("dev:learner-one");
    mocks.load.mockResolvedValue(dictionary);
    const { rerender } = render(episodeCard("same"));
    fireEvent.change(await showFollowUp(), {
      target: { value: "Private draft" },
    });
    closeFollowUp();
    act(() => api.setToken("dev:learner-two"));
    rerender(episodeCard("same"));
    expect((await showFollowUp()).value).toBe("");
  } finally {
    cleanup();
    api.setToken(previous ?? "");
  }
});
it.each([true, false])(
  "routes a late answer only to its original card (same card %s)",
  async (sameCard) => {
    mocks.load.mockResolvedValue(dictionary);
    let finish!: (answer: string) => void;
    mocks.answer.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(episodeCard("first"));
    await showFollowUp();
    fireEvent.click(screen.getByRole("button", { name: "Another example" }));
    await screen.findByRole("status");
    expect(mocks.answer.mock.calls.at(-1)?.[1].context).toBe("Before\nAfter");
    closeFollowUp();
    if (!sameCard) rerender(episodeCard("second"));
    await act(async () => finish("An answer for the first card."));
    await showFollowUp();
    const thread = screen.getByRole("log");
    expect(thread.textContent?.includes("An answer for the first card.")).toBe(
      sameCard,
    );
    expect(mocks.answer).toHaveBeenCalledTimes(1);
  },
);
