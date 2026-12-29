// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  IndexedReadingCache,
  ReadingRepository,
} from "../lib/readingRepository";
import ReadingImport from "./ReadingImport";

vi.mock("../lib/readingImportMedia", async (original) => ({
  ...(await original<typeof import("../lib/readingImportMedia")>()),
  canTranscribeReadingAudio: () => true,
  transcribeReadingAudio: async () => ({
    id: "11111111-1111-4111-8111-111111111111",
    title: "Transcript",
    author: "",
    lang: "ja",
    sentences: [{ text: "Before correction." }],
  }),
}));

vi.mock("../lib/readingLocalTools", () => ({
  readingTools: async () => ({ alignment: false }),
}));
vi.mock("./ReadingDialog", () => ({
  default: ({
    children,
    footer,
  }: {
    children: React.ReactNode;
    footer?: React.ReactNode;
  }) => (
    <>
      {children}
      {footer}
    </>
  ),
}));
afterEach(cleanup);

it.each([true, false])(
  "offers a saved inbox draft only for matching source bytes (match %s)",
  async (same) => {
    const cache = new IndexedReadingCache();
    const repo = new ReadingRepository("fixture", cache);
    const encode = (value: string) => new TextEncoder().encode(value).buffer;
    const draft = {
      text: {
        name: "shared.txt",
        type: "text/plain",
        bytes: encode(same ? "first" : "other"),
      },
      audio: null,
      title: "Previous draft",
      author: "",
      model: "",
      align: false,
    };
    vi.spyOn(cache, "get").mockResolvedValue(draft);
    const save = vi.spyOn(cache, "put").mockResolvedValue(undefined);
    const source = Object.assign(new File(["first"], "shared.txt"), {
      arrayBuffer: async () => encode("first"),
    });
    render(
      <ReadingImport
        repository={repo}
        lang="ja"
        onClose={vi.fn()}
        onAdded={vi.fn()}
        initialText={source}
        inboxId="inbox-test"
        draftId="inbox-inbox-test"
      />,
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: /Resume import|Add to my library/ })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(!!screen.queryByText("Resume import")).toBe(same);
    expect(!!screen.queryByDisplayValue("Previous draft")).toBe(same);
    expect(save).not.toHaveBeenCalled();
  },
);

it.each(["text", "audio"])(
  "keeps the shared %s attached while allowing a companion file",
  async (kind) => {
    const cache = new IndexedReadingCache();
    vi.spyOn(cache, "get").mockResolvedValue(undefined);
    const repo = new ReadingRepository("fixture", cache);
    const audio = kind === "audio";
    const original = new File(["shared"], audio ? "shared.wav" : "shared.txt");
    const replacement = new File(
      ["replacement"],
      audio ? "other.wav" : "other.txt",
    );
    const companion = new File(
      ["companion"],
      audio ? "extra.txt" : "extra.wav",
    );
    const view = render(
      <ReadingImport
        repository={repo}
        lang="ja"
        onClose={vi.fn()}
        onAdded={vi.fn()}
        initialAudio={audio ? original : undefined}
        initialText={audio ? undefined : original}
        inboxId="inbox-test"
        draftId="inbox-inbox-test"
      />,
    );
    const textLabel = "Text or aligned transcript";
    const primary = screen.getByLabelText(audio ? "Audiobook" : textLabel);
    const other = screen.getByLabelText(audio ? textLabel : "Audiobook");
    await waitFor(() => expect(other.hasAttribute("disabled")).toBe(false));
    fireEvent.drop(view.container.querySelector(".reading-drop")!, {
      dataTransfer: { files: [replacement, companion] },
    });
    expect(screen.queryByText(replacement.name)).toBeNull();
    expect(screen.getByText(original.name)).toBeTruthy();
    expect(screen.getByText(companion.name)).toBeTruthy();
    expect(primary.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Paste" })).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: audio ? "Remove audiobook" : "Remove text or aligned transcript",
      }),
    ).toBeNull();
  },
);

it("reuses the parsed ID after draft cleanup fails", async () => {
  const cache = new IndexedReadingCache();
  const repo = new ReadingRepository("fixture", cache);
  vi.spyOn(cache, "get").mockResolvedValue(undefined);
  vi.spyOn(cache, "all").mockResolvedValue([]);
  vi.spyOn(cache, "delete").mockResolvedValue(undefined);
  let fail = true;
  vi.spyOn(cache, "put").mockImplementation(async (_, value) => {
    if (value === null && fail) {
      fail = false;
      throw Error("cleanup failed");
    }
  });
  const add = vi
    .spyOn(repo, "add")
    .mockResolvedValue({} as Awaited<ReturnType<typeof repo.add>>);
  const done = vi.fn();
  render(
    <ReadingImport
      repository={repo}
      lang="ja"
      onClose={vi.fn()}
      onAdded={done}
    />,
  );
  const input = screen.getByLabelText("Text or aligned transcript");
  await waitFor(() => expect(input.hasAttribute("disabled")).toBe(false));
  const file = Object.assign(new File(["hello."], "sample.txt"), {
    text: async () => "hello.",
    arrayBuffer: async () => new ArrayBuffer(6),
  });
  fireEvent.change(input, { target: { files: [file] } });
  fireEvent.click(screen.getByText("Add to my library"));
  await screen.findByText("cleanup failed");
  fireEvent.click(screen.getByText("Resume import"));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(add).toHaveBeenCalledTimes(2);
  expect(add.mock.calls[1][0].id).toBe(add.mock.calls[0][0].id);
});

it("reopens a corrected transcript after a second import", async () => {
  const cache = new IndexedReadingCache();
  const repo = new ReadingRepository("concurrent-imports", cache);
  const values = new Map<string, unknown>();
  vi.spyOn(cache, "get").mockImplementation(
    async <T,>(key: string) => values.get(key) as T | undefined,
  );
  vi.spyOn(cache, "all").mockImplementation(async <T,>(prefix: string) =>
    [...values]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, value]) => value as T),
  );
  vi.spyOn(cache, "put").mockImplementation(async (key, value) => {
    values.set(key, structuredClone(value));
  });
  vi.spyOn(cache, "delete").mockImplementation(async (key) => {
    values.delete(key);
  });
  const add = vi
    .spyOn(repo, "add")
    .mockResolvedValue({} as Awaited<ReturnType<typeof repo.add>>);
  const done = vi.fn();
  const form = (
    <ReadingImport
      repository={repo}
      lang="ja"
      onClose={vi.fn()}
      onAdded={done}
    />
  );
  const first = render(form);
  const second = render(form);
  const left = within(first.container);
  const right = within(second.container);
  const audio = Object.assign(new File(["wav"], "fixture.wav"), {
    arrayBuffer: async () => new ArrayBuffer(3),
  });
  const text = Object.assign(new File(["独立。"], "other.txt"), {
    text: async () => "独立。",
    arrayBuffer: async () => new ArrayBuffer(6),
  });
  const leftFile = left.getByLabelText("Audiobook");
  const rightFile = right.getByLabelText("Text or aligned transcript");
  await waitFor(() =>
    expect(
      [leftFile, rightFile].every((input) => !input.hasAttribute("disabled")),
    ).toBe(true),
  );
  fireEvent.change(leftFile, { target: { files: [audio] } });
  fireEvent.click(left.getByText("Transcribe and preview"));
  const passage = await left.findByRole("textbox", { name: "Passage 1" });
  fireEvent.change(passage, { target: { value: "Corrected locally." } });
  expect(add).not.toHaveBeenCalled();
  fireEvent.change(rightFile, { target: { files: [text] } });
  fireEvent.click(right.getByText("Add to my library"));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(add.mock.calls[0][0].sentences[0].text).toBe("独立。");
  first.unmount();
  second.unmount();

  const reopened = render(form);
  fireEvent.click(await within(reopened.container).findByText("Resume import"));
  const restored = await within(reopened.container).findByRole("textbox", {
    name: "Passage 1",
  });
  expect((restored as HTMLTextAreaElement).value).toBe("Corrected locally.");
  expect(add).toHaveBeenCalledOnce();
});
