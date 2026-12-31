// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import { emptyReadingProgress, type ReadingRecord } from "../lib/reading";
import { ReadingRepository } from "../lib/readingRepository";
import { doc } from "../lib/readingRepository.testFixtures";
import ReaderView from "./ReaderView";

// Open the real comparison without the audio controller or reader viewport.
vi.mock("./reader/ReaderSession", async () => {
  const { default: ReadingConflict } = await import("./ReadingConflict");
  return {
    ReaderSession: ({
      initial,
      repository,
    }: {
      initial: ReadingRecord;
      repository: ReadingRepository;
    }) => (
      <ReadingConflict
        local={initial}
        repository={repository}
        close={vi.fn()}
        restore={vi.fn()}
      />
    ),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.setToken("");
  api.setBaseUrl("");
});

const local: ReadingRecord = {
  document: { ...doc, title: "Synthetic private chapter" },
  progress: { ...emptyReadingProgress(), audioMs: 2300 },
  version: 2,
  updatedAtMs: 1000,
};
const remote: ReadingRecord = {
  ...local,
  progress: { ...local.progress, sentence: 1, audioMs: 8400 },
  version: 3,
  updatedAtMs: 2000,
};
function prepare() {
  api.setToken("dev:reading-owner");
  vi.spyOn(ReadingRepository.prototype, "open").mockResolvedValue({
    record: local,
    pending: true,
  });
  return vi
    .spyOn(ReadingRepository.prototype, "comparePlaces")
    .mockResolvedValue({ local, remote });
}

it.each(["account", "sign out", "server"])(
  "hides an open comparison on a change of %s",
  async (kind) => {
    prepare();
    const save = vi.spyOn(ReadingRepository.prototype, "resolvePlace");
    render(<ReaderView id={doc.id} onBack={vi.fn()} />);
    const cloud = await screen.findByRole("radio", { name: /Cloud copy/ });
    fireEvent.click(cloud);
    expect(screen.getByLabelText("Position preview")).toBeTruthy();
    act(() => {
      if (kind === "server") api.setBaseUrl("https://other.example.test");
      else api.setToken(kind === "account" ? "dev:second-reader" : "");
    });
    expect(screen.queryByText("Synthetic private chapter")).toBeNull();
    expect(screen.queryByLabelText("Position preview")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(save).not.toHaveBeenCalled();
  },
);

it("never loads the private route without a session", () => {
  api.setToken("");
  const open = vi.spyOn(ReadingRepository.prototype, "open");
  const back = vi.fn();
  render(<ReaderView id={doc.id} onBack={back} />);
  expect(screen.getByRole("alert").textContent).toContain("Account changed");
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(back).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
});

it("ignores a late comparison after the active reader changes", async () => {
  const compare = prepare();
  let finish!: (pair: { local: ReadingRecord; remote: ReadingRecord }) => void;
  compare.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  render(<ReaderView id={doc.id} onBack={vi.fn()} />);
  await screen.findByText("Checking progress…");
  act(() => api.setToken("dev:second-reader"));
  await act(async () => finish({ local, remote }));
  expect(screen.queryByRole("radio", { name: /Cloud copy/ })).toBeNull();
  expect(screen.queryByText("Synthetic private chapter")).toBeNull();
});

it("keeps the preview during unrelated storage changes", async () => {
  prepare();
  render(<ReaderView id={doc.id} onBack={vi.fn()} />);
  fireEvent.click(await screen.findByRole("radio", { name: /Cloud copy/ }));
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: "theme" }));
  });
  expect(screen.getByLabelText("Position preview").textContent).toContain(
    "Passage 2",
  );
});
