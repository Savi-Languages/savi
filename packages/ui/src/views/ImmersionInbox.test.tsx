// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  configureIncomingShares,
  ImmersionInbox,
  type InboxItem,
  type IncomingShare,
} from "../lib/immersionInbox";
import { ReadingRepository } from "../lib/readingRepository";
import Inbox from "./ImmersionInbox";

vi.mock("./ReadingDialog", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

afterEach(() => {
  cleanup();
  configureIncomingShares();
  vi.restoreAllMocks();
});

const item: InboxItem = {
  id: "local",
  kind: "Text",
  at: 1,
  title: "new.txt",
  size: 3,
};
const show = () =>
  render(
    <Inbox
      repository={new ReadingRepository("fixture")}
      lang="ja"
      onAdded={vi.fn()}
      onClose={vi.fn()}
    />,
  );

it("keeps a newer edit when an earlier passage finishes saving", async () => {
  let finish!: () => void;
  vi.spyOn(ImmersionInbox.prototype, "list").mockResolvedValue([]);
  vi.spyOn(ImmersionInbox.prototype, "add").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(item);
      }),
  );
  show();
  const composer = screen.getByLabelText("Link or text");
  fireEvent.change(composer, { target: { value: "First" } });
  fireEvent.click(screen.getByText("Save in inbox"));
  fireEvent.change(composer, { target: { value: "Second" } });
  await act(async () => finish());
  expect((composer as HTMLTextAreaElement).value).toBe("Second");
});

it("ignores stale inbox results after a new share", async () => {
  const share: IncomingShare = {
    id: "new",
    label: "new.pdf",
    read: vi.fn(),
    discard: vi.fn(),
  };
  let finishList!: () => void, finishIncoming!: () => void;
  vi.spyOn(ImmersionInbox.prototype, "list")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishList = () => resolve([]);
        }),
    )
    .mockResolvedValue([item]);
  configureIncomingShares(
    vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishIncoming = () => resolve([]);
          }),
      )
      .mockResolvedValue([share]),
  );
  show();
  await act(async () => {
    window.dispatchEvent(new Event("soak-inbox"));
  });
  expect(screen.getByText("Review new.pdf")).toBeTruthy();
  expect(screen.getByText("new.txt")).toBeTruthy();
  await act(async () => {
    finishList();
    finishIncoming();
  });
  expect(screen.queryByText("Review new.pdf")).toBeTruthy();
  expect(screen.queryByText("new.txt")).toBeTruthy();
  expect(share.read).not.toHaveBeenCalled();
  expect(share.discard).not.toHaveBeenCalled();
});

it("shows when a share was captured in the preview and list", async () => {
  const capturedAt = 1700000000123;
  const entry = { ...item, at: capturedAt };
  const file = new File(["text"], item.title);
  const share = {
    label: item.title,
    id: item.id,
    capturedAt,
    read: vi.fn(async () => file),
    discard: vi.fn(async () => {}),
  };
  configureIncomingShares(async () => [share]);
  vi.spyOn(ImmersionInbox.prototype, "list").mockResolvedValue([entry]);
  const add = vi
    .spyOn(ImmersionInbox.prototype, "add")
    .mockResolvedValue(entry);
  vi.spyOn(ImmersionInbox.prototype, "file").mockResolvedValue(file);
  Object.assign(file, { slice: () => ({ text: async () => "text" }) });
  show();
  fireEvent.click(await screen.findByText("Review new.txt"));
  await screen.findByText("Review import");
  expect(add).toHaveBeenCalledWith(file, capturedAt);
  const time = () => document.querySelector("time")?.dateTime;
  expect(time()).toBe(new Date(capturedAt).toISOString());
  fireEvent.click(screen.getByText("Keep in inbox"));
  expect(time()).toBe(new Date(capturedAt).toISOString());
});

it("keeps a share for retry after a storage error", async () => {
  const file = new File(["%PDF-1.6"], "retry.pdf");
  const share: IncomingShare = {
    id: "retry",
    label: file.name,
    read: vi.fn(async () => file),
    discard: vi.fn(async () => {}),
  };
  configureIncomingShares(async () => [share]);
  const pdf: InboxItem = { ...item, kind: "PDF", title: file.name };
  vi.spyOn(ImmersionInbox.prototype, "list").mockResolvedValue([]);
  vi.spyOn(ImmersionInbox.prototype, "add")
    .mockRejectedValueOnce(Error("Storage full"))
    .mockResolvedValue(pdf);
  vi.spyOn(ImmersionInbox.prototype, "file").mockResolvedValue(file);
  show();
  const review = await screen.findByText("Review retry.pdf");
  expect(share.read).not.toHaveBeenCalled();
  fireEvent.click(review);
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "Storage full",
  );
  expect(share.discard).not.toHaveBeenCalled();
  fireEvent.click(review);
  expect(await screen.findByText("Review import")).toBeTruthy();
  expect(share.discard).toHaveBeenCalledOnce();
  expect(share.read).toHaveBeenCalledTimes(2);
});
