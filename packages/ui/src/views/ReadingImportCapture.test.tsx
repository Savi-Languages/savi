// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import ReadingImport from "./ReadingImport";
import { ReadingRepository } from "../lib/readingRepository";
vi.mock("../lib/readingLocalTools", () => ({
  readingTools: async () => ({ alignment: false }),
}));
vi.mock("../lib/readingImportMedia", () => ({
  READING_MODELS: [],
  canTranscribeReadingAudio: () => true,
  readingDefaultModel: () => "test",
  readingModelDescription: () => "",
  transcribeReadingAudio: vi.fn(),
}));
afterEach(cleanup);

async function savedCapture() {
  const initial = {
    text: null,
    audio: { name: "part.wav", type: "audio/wav", bytes: new ArrayBuffer(8) },
    title: "",
    author: "",
    model: "test",
    align: false,
    document: {
      id: "11111111-1111-4111-8111-111111111111",
      title: "Local file",
      author: "",
      lang: "ja",
      sentences: [{ text: "First." }],
    },
  };
  let current: typeof initial | null = initial;
  const cache = {
    get: async () => current,
    put: vi.fn(async (_key: string, next: typeof current) => {
      current = next;
    }),
  };
  const hold = () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    cache.put.mockImplementationOnce(async (_, next) => {
      await gate;
      current = next;
    });
    return () =>
      act(async () => {
        release();
        await gate;
      });
  };
  const repository = new ReadingRepository("synthetic", cache as never);
  const add = vi.spyOn(repository, "add").mockResolvedValue({} as never);
  const close = vi.fn();
  const done = vi.fn();
  render(
    <ReadingImport
      lang="ja"
      repository={repository}
      initialAudio={new File(["a"], "a.wav")}
      origin="device-capture"
      draftId="capture-a"
      onAdded={done}
      onClose={close}
    />,
  );
  const input = await screen.findByLabelText("Passage 1");
  const change = (value: string) =>
    fireEvent.change(input, { target: { value } });
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  return { cache, hold, add, done, close, change, click };
}

it("waits for edits to persist in order before closing", async () => {
  const { hold, change, click, close, cache } = await savedCapture();
  const release = hold();
  change("First correction");
  await waitFor(() => expect(cache.put).toHaveBeenCalledOnce());
  change("Intermediate correction");
  change("Last correction");
  fireEvent.change(screen.getByLabelText("Title"), {
    target: { value: "Captured lesson" },
  });
  click("Save for later");
  expect(close).not.toHaveBeenCalled();
  await release();
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  const saved = await cache.get();
  expect(saved?.document.sentences[0].text).toBe("Last correction");
  expect(saved?.title).toBe("Captured lesson");
  expect(cache.put).toHaveBeenCalledTimes(2);
});

it("does not resurrect a discarded draft after a slow edit", async () => {
  const { hold, change, click, close, cache } = await savedCapture();
  const release = hold();
  change("Correction");
  await waitFor(() => expect(cache.put).toHaveBeenCalledOnce());
  click("Discard draft");
  click("Discard draft and close");
  expect(close).not.toHaveBeenCalled();
  await release();
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(await cache.get()).toBeNull();
});

it("keeps unsaved edits visible after a failed close and retries", async () => {
  const { change, click, close, cache } = await savedCapture();
  cache.put.mockRejectedValue(Error("storage full"));
  change("Correction");
  await screen.findByText(/Could not save your correction/);
  click("Close Add a book");
  await waitFor(() => expect(cache.put.mock.calls.length).toBeGreaterThan(1));
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("Correction")).toBeTruthy();
  cache.put.mockImplementation(async () => {});
  click("Save for later");
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
});

it("pauses during the final write and publishes once on resume", async () => {
  const { hold, click, change, add, done, cache } = await savedCapture();
  cache.put.mockResolvedValueOnce(undefined);
  const release = hold();
  click("Save reviewed transcript");
  await waitFor(() => expect(cache.put).toHaveBeenCalledTimes(2));
  click("Pause import");
  await release();
  expect(add).not.toHaveBeenCalled();
  expect(done).not.toHaveBeenCalled();
  expect(await cache.get()).not.toBeNull();
  await screen.findByText(/Import paused/);
  change("Resumed correction");
  click("Save reviewed transcript");
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(add).toHaveBeenCalledOnce();
  expect(add.mock.calls[0][0].sentences[0].text).toBe("Resumed correction");
  expect(await cache.get()).toBeNull();
});

it("waits for corrections before publishing the latest text", async () => {
  const { hold, change, click, add, done, cache } = await savedCapture();
  const release = hold();
  change("Earlier");
  await waitFor(() => expect(cache.put).toHaveBeenCalledOnce());
  change("Final");
  click("Save reviewed transcript");
  expect(add).not.toHaveBeenCalled();
  await release();
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(add).toHaveBeenCalledOnce();
  expect(add.mock.calls[0][0].sentences[0].text).toBe("Final");
  expect(await cache.get()).toBeNull();
});
it("keeps a newly chosen file while restoring its companion file", async () => {
  let finish!: (value: unknown) => void;
  const cache = {
    all: async () => [],
    get: vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    ),
  };
  const repository = new ReadingRepository("restore", cache as never);
  render(
    <ReadingImport
      lang="ja"
      repository={repository}
      onAdded={() => {}}
      onClose={() => {}}
    />,
  );
  await waitFor(() => expect(cache.get).toHaveBeenCalledOnce());
  fireEvent.change(screen.getByLabelText("Audiobook"), {
    target: { files: [new File(["new"], "new.wav")] },
  });
  const file = { type: "text/plain", bytes: new ArrayBuffer(3) };
  finish({
    text: { ...file, name: "existing.txt" },
    audio: { ...file, name: "previous.wav" },
    title: "My book",
    author: "",
    model: "test",
    align: false,
  });
  await screen.findByText("existing.txt");
  expect(screen.getByText("new.wav")).toBeTruthy();
  expect(screen.queryByText("previous.wav")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Add to my library" }),
  ).toBeTruthy();
});
it(
  "preserves device capture provenance when an older transcript draft is " +
    "reviewed",
  async () => {
    const document = {
      id: "11111111-1111-4111-8111-111111111111",
      title: "Recording",
      author: "",
      lang: "ja",
      sentences: [{ text: "猫。" }],
    };
    const cache = {
      get: vi.fn(async () => ({
        document,
        text: null,
        audio: {
          name: "recording.wav",
          type: "audio/wav",
          bytes: new ArrayBuffer(5),
        },
        title: "",
        author: "",
        model: "test",
        align: false,
      })),
      put: vi.fn(async () => {}),
      all: async () => [],
    };
    const repository = new ReadingRepository("capture", cache as never);
    const add = vi.spyOn(repository, "add").mockResolvedValue({} as never);
    render(
      <ReadingImport
        lang="ja"
        repository={repository}
        onClose={() => {}}
        onAdded={() => {}}
        initialAudio={new File(["audio"], "recording.wav")}
        draftId="capture-old"
        origin="device-capture"
      />,
    );
    const save = await screen.findByRole("button", {
      name: "Save reviewed transcript",
    });
    await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
    expect(screen.getByText(/saved locally unless/)).toBeTruthy();
    fireEvent.click(save);
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        { ...document, origin: "device-capture" },
        expect.any(File),
      ),
    );
  },
);
