// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReadingRepository } from "../lib/readingRepository";
import ReadingImport from "./ReadingImport";

vi.mock("../lib/readingLocalTools", () => ({
  readingTools: async () => ({ alignment: false }),
}));
vi.mock("./ReadingDialog", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
afterEach(cleanup);

it("reuses the parsed ID after draft cleanup fails", async () => {
  const repo = new ReadingRepository("fixture");
  vi.spyOn(repo.cache, "get").mockResolvedValue(undefined);
  let fail = true;
  vi.spyOn(repo.cache, "put").mockImplementation(async (_, value) => {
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
