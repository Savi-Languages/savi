// @vitest-environment jsdom
import {
  act,
  render,
  screen,
  fireEvent,
  cleanup,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  prompt: vi.fn(),
  generate: vi.fn(),
  regenerate: vi.fn(),
}));
vi.mock("../lib/reviewCard", () => ({
  reviewCardPrompt: mocks.prompt,
  loadReviewCard: mocks.generate,
  regenerateReviewCard: mocks.regenerate,
}));
import ReviewPromptEditor from "./ReviewPromptEditor";
import type { WatchReviewItem } from "../lib/watchReview";
const item = {
  id: "one",
  focus: "教授",
  lineText: "教授を目指してる",
  episodeId: "ep",
} as WatchReviewItem;
const card = {
  html: "original",
  source: "savi" as const,
  enriched: false,
  media: {},
  prompt: "Original prompt",
  promptStatus: "prepared" as const,
  instructions: "Use simple English",
};
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it(
  "uses the non-persisting default " +
    "generation path from the collapsed panel",
  async () => {
    let finish!: (value: typeof card) => void;
    mocks.generate.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const updated = vi.fn();
    render(
      <ReviewPromptEditor item={item} card={card} onRegenerated={updated} />,
    );
    expect(mocks.regenerate).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Generate explanation with AI" }),
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(mocks.generate).toHaveBeenCalledWith(item, true);
    expect(mocks.regenerate).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain(
      "AI is generating",
    );
    await act(async () => finish({ ...card, enriched: true, html: "updated" }));
    expect(updated).toHaveBeenCalledOnce();
    expect(screen.getByText(/Explanation generated/)).toBeTruthy();
  },
);
it("shows failure and allows retry without expanding the panel", async () => {
  mocks.generate
    .mockRejectedValueOnce(Error("Provider unavailable"))
    .mockResolvedValueOnce({ ...card, enriched: true });
  render(
    <ReviewPromptEditor item={item} card={card} onRegenerated={vi.fn()} />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Generate explanation with AI" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Provider unavailable",
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Generate explanation with AI" }),
  );
  await screen.findByText(/Explanation generated/);
  expect(mocks.generate).toHaveBeenCalledTimes(2);
});
it(
  "sends the edited prompt verbatim " + "only after explicit regeneration",
  async () => {
    const onRegenerated = vi.fn();
    mocks.regenerate.mockResolvedValue({
      ...card,
      html: "new",
      prompt: "Edited prompt",
      promptStatus: "sent",
    });
    render(
      <ReviewPromptEditor
        item={item}
        card={card}
        onRegenerated={onRegenerated}
      />,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /AI prompt & teaching/ }),
    );
    const editor = await screen.findByRole("textbox", {
      name: "Teaching preferences",
    });
    expect((editor as HTMLTextAreaElement).value).toBe("Use simple English");
    fireEvent.change(editor, { target: { value: "Edited prompt" } });
    expect(mocks.regenerate).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Regenerate explanation" }),
    );
    await screen.findByText(/Explanation updated/);
    expect(mocks.regenerate).toHaveBeenCalledWith(item, "Edited prompt");
    expect(onRegenerated).toHaveBeenCalledOnce();
  },
);

it(
  "uses saved preferences from the collapsed " +
    "panel after discarding a visible draft",
  async () => {
    mocks.regenerate.mockResolvedValue(card);
    render(
      <ReviewPromptEditor
        item={item}
        card={{ ...card, enriched: true }}
        onRegenerated={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /AI prompt & teaching/ }),
    );
    const editor = await screen.findByRole("textbox", {
      name: "Teaching preferences",
    });
    fireEvent.change(editor, { target: { value: "Unsaved hidden edit" } });
    fireEvent.click(
      screen.getByRole("button", { name: /AI prompt & teaching/ }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Regenerate explanation with AI" }),
    );
    await screen.findByText(/Explanation updated/);
    expect(mocks.regenerate).toHaveBeenCalledWith(item, "Use simple English");
  },
);

it("does not offer Savi regeneration for an Anki-sourced card", () => {
  render(
    <ReviewPromptEditor
      item={item}
      card={{ ...card, source: "anki" }}
      onRegenerated={vi.fn()}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "Generate explanation with AI" }),
  ).toBeNull();
});

it(
  "shows AI progress throughout " + "regeneration and clears it on failure",
  async () => {
    let fail!: (error: Error) => void;
    mocks.regenerate.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    render(
      <ReviewPromptEditor item={item} card={card} onRegenerated={vi.fn()} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /AI prompt & teaching/ }),
    );
    await screen.findByDisplayValue("Use simple English");
    fireEvent.click(
      screen.getByRole("button", { name: "Regenerate explanation" }),
    );
    expect(screen.getByRole("status").textContent).toContain(
      "AI is regenerating",
    );
    await act(async () => fail(Error("Provider unavailable")));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "Provider unavailable",
    );
  },
);
it("keeps the existing card and draft on provider failure", async () => {
  const onRegenerated = vi.fn();
  mocks.regenerate.mockRejectedValue(Error("Provider unavailable"));
  render(
    <ReviewPromptEditor
      item={item}
      card={card}
      onRegenerated={onRegenerated}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /AI prompt & teaching/ }));
  await screen.findByRole("textbox", { name: "Teaching preferences" });
  fireEvent.click(
    screen.getByRole("button", { name: "Regenerate explanation" }),
  );
  await screen.findByRole("alert");
  expect(onRegenerated).not.toHaveBeenCalled();
  expect(
    (
      screen.getByRole("textbox", {
        name: "Teaching preferences",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("Use simple English");
});
it(
  "prepares a default prompt for legacy " +
    "cards and resets without generating",
  async () => {
    mocks.prompt.mockResolvedValue(card);
    render(
      <ReviewPromptEditor
        item={item}
        card={{ ...card, prompt: undefined }}
        onRegenerated={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /AI prompt & teaching/ }),
    );
    await screen.findByDisplayValue("Use simple English");
    fireEvent.click(screen.getByRole("button", { name: "Reset preferences" }));
    expect(mocks.prompt).toHaveBeenLastCalledWith(item, true);
    expect(mocks.regenerate).not.toHaveBeenCalled();
  },
);

it(
  "locks the full prompt while allowing " + "teaching preferences to change",
  async () => {
    render(
      <ReviewPromptEditor item={item} card={card} onRegenerated={vi.fn()} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /AI prompt & teaching/ }),
    );
    await screen.findByDisplayValue("Use simple English");
    fireEvent.click(screen.getByText("Full AI prompt · read-only"));
    const full = screen.getByRole("textbox", {
      name: "Full AI prompt",
    }) as HTMLTextAreaElement;
    expect(full.readOnly).toBe(true);
    expect(full.value).toBe("Original prompt");
    expect(
      (
        screen.getByRole("textbox", {
          name: "Teaching preferences",
        }) as HTMLTextAreaElement
      ).readOnly,
    ).toBe(false);
  },
);
