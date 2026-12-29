// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { emptyReadingProgress, type ReadingRecord } from "../lib/reading";
import { ReadingRepository } from "../lib/readingRepository";
import ReadingConflict from "./ReadingConflict";

afterEach(cleanup);

const local: ReadingRecord = {
  document: {
    id: "11111111-1111-4111-8111-111111111111",
    title: "A long morning",
    author: "",
    lang: "en",
    sentences: [{ text: "At home." }, { text: "A walk." }, { text: "Rain." }],
  },
  progress: { ...emptyReadingProgress(), lastReadAtMs: 2000 },
  version: 1,
  updatedAtMs: 2000,
};
const remote = {
  ...local,
  version: 2,
  progress: { ...local.progress, sentence: 1, audioMs: 8100 },
};
function setup() {
  const repository = new ReadingRepository("demo");
  const compare = vi
    .spyOn(repository, "comparePlaces")
    .mockResolvedValue({ local, remote });
  const resolve = vi
    .spyOn(repository, "resolvePlace")
    .mockResolvedValue(remote);
  const close = vi.fn();
  const restore = vi.fn();
  render(<ReadingConflict {...{ local, repository, close, restore }} />);
  return { compare, resolve, close, restore };
}
const button = (name: string) => screen.getByRole("button", { name });
const apply = () => button("Use selected position");

it("keeps both previews after failure and refreshes both copies", async () => {
  const { compare, resolve, restore } = setup();
  const device = await screen.findByRole("radio", { name: /This device/ });
  expect(device.closest("label")?.textContent).not.toContain("Audio");
  const cloud = screen.getByRole("radio", { name: /Cloud copy.*Audio 0:08/ });
  resolve.mockRejectedValueOnce(Error("Changed in another tab"));
  fireEvent.click(device);
  fireEvent.click(apply());
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Position preview").textContent).toContain(
    "Passage 1",
  );
  fireEvent.click(cloud);
  expect(screen.getByLabelText("Position preview").textContent).toContain(
    "Passage 2",
  );
  expect(restore).not.toHaveBeenCalled();
  const moved = { ...local, progress: { ...local.progress, sentence: 2 } };
  compare.mockResolvedValueOnce({ local: moved, remote });
  fireEvent.click(button("Refresh"));
  const fresh = await screen.findByRole("radio", { name: /This device.*Rain/ });
  expect((apply() as HTMLButtonElement).disabled).toBe(true);
  resolve.mockResolvedValueOnce(moved);
  fireEvent.click(fresh);
  fireEvent.click(apply());
  await screen.findByText("Syncing…");
  expect(resolve).toHaveBeenLastCalledWith(moved, remote, "device");
  expect(restore).toHaveBeenCalledWith(moved);
});

it("never applies twice while an earlier save is pending", async () => {
  const { resolve, close } = setup();
  resolve.mockReturnValueOnce(new Promise(() => {}));
  fireEvent.click(await screen.findByRole("radio", { name: /Cloud copy/ }));
  const confirm = apply();
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  fireEvent.click(button("Close Choose your place"));
  expect(close).not.toHaveBeenCalled();
  expect(resolve).toHaveBeenCalledTimes(1);
});
