// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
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
