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
import { configureArticleReader } from "../lib/articleReader";

vi.mock("./ReadingDialog", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

afterEach(() => {
  cleanup();
  configureArticleReader();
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

const url = "https://en.wikipedia.org/wiki/Paper_Moon";
const valid = () =>
  Response.json({
    query: {
      pages: [
        { ns: 0, pageid: 5, title: "Paper Moon", extract: "A paper moon" },
      ],
    },
  });

function articleSetup(request: typeof fetch) {
  vi.spyOn(ImmersionInbox.prototype, "list").mockResolvedValue([]);
  const guard = vi
    .spyOn(ImmersionInbox.prototype, "guard")
    .mockImplementation(() => {});
  const save = vi.spyOn(ImmersionInbox.prototype, "addArticle");
  configureArticleReader(request);
  const view = show();
  fireEvent.change(screen.getByLabelText("Link or text"), {
    target: { value: "unsaved draft" },
  });
  fireEvent.click(screen.getByText("Read a public article"));
  fireEvent.change(screen.getByLabelText("Public article URL"), {
    target: { value: url },
  });
  return { guard, save, view };
}

it("keeps unconfigured inboxes offline", async () => {
  vi.spyOn(ImmersionInbox.prototype, "list").mockResolvedValue([]);
  show();
  await screen.findByText("Pending (0)");
  expect(screen.queryByText("Read a public article")).toBeNull();
});

it.each(["close", "account"])(
  "aborts a late introduction on %s",
  async (mode) => {
    let finish!: (reply: Response) => void;
    const request = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const { save, view } = articleSetup(request);
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Allow once and read"));
    const signal = request.mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);
    if (mode === "close") {
      fireEvent.click(screen.getByText("Turn off and close"));
    } else {
      view.rerender(
        <Inbox
          repository={new ReadingRepository("next")}
          lang="ja"
          onClose={vi.fn()}
          onAdded={vi.fn()}
        />,
      );
    }
    expect(signal?.aborted).toBe(true);
    await act(async () => finish(valid()));
    expect(screen.queryByText(/Save selection/)).toBeNull();
    expect(screen.getByLabelText("Link or text")).toHaveProperty(
      "value",
      mode === "close" ? "unsaved draft" : "",
    );
    expect(save).not.toHaveBeenCalled();
  },
);

it("checks ownership before requesting or showing text", async () => {
  const request = vi.fn<typeof fetch>(async () => valid());
  const { guard, save } = articleSetup(request);
  const stale = () => {
    throw Error("Account changed.");
  };
  guard.mockImplementationOnce(stale);
  fireEvent.click(screen.getByText("Allow once and read"));
  await screen.findByRole("alert");
  expect(request).not.toHaveBeenCalled();
  guard.mockImplementationOnce(() => {}).mockImplementationOnce(stale);
  fireEvent.click(screen.getByText("Allow once and read"));
  await screen.findByRole("alert");
  expect(request).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Save selection/)).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("extends a keyboard selection by whole characters", async () => {
  const { save } = articleSetup(async () =>
    Response.json({
      query: {
        pages: [
          {
            ns: 0,
            pageid: 5,
            title: "Paper Moon",
            extract: "春🌙か\u3099来た。",
          },
        ],
      },
    }),
  );
  save.mockRejectedValueOnce(Error("Storage full"));
  fireEvent.click(screen.getByText("Allow once and read"));
  const area = (await screen.findByLabelText(
    /Select a passage/,
  )) as HTMLTextAreaElement;
  const button = screen.getByText("Save selection");
  area.focus();
  area.setSelectionRange(1, 1);
  function extend(key: string) {
    fireEvent.keyDown(area, { key, shiftKey: true });
    fireEvent.keyUp(area, { key, shiftKey: true });
  }
  extend("ArrowRight");
  expect(area.selectionEnd).toBe(3);
  expect(button).toHaveProperty("disabled", false);
  extend("ArrowLeft");
  expect(button).toHaveProperty("disabled", true);
  extend("ArrowLeft");
  expect(area.selectionStart).toBe(0);
  extend("ArrowRight");
  extend("ArrowRight");
  extend("ArrowRight");
  expect(area.selectionEnd).toBe(5);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(button);
  await screen.findByText("Storage full");
  expect(save).toHaveBeenCalledWith("🌙か\u3099", url);
});

it("saves only the confirmed highlight and permits retry", async () => {
  const { save } = articleSetup(async () => valid());
  const entry = { ...item, articleSource: url };
  save.mockRejectedValueOnce(Error("Storage full")).mockResolvedValue(entry);
  const file = new File(["paper"], "Article.txt");
  Object.assign(file, { text: async () => "paper" });
  vi.spyOn(ImmersionInbox.prototype, "file").mockResolvedValue(file);
  fireEvent.click(screen.getByText("Allow once and read"));
  const area = (await screen.findByLabelText(
    /Select a passage/,
  )) as HTMLTextAreaElement;
  const button = screen.getByText("Save selection");
  expect(button).toHaveProperty("disabled", true);
  area.focus();
  fireEvent.select(area, { target: { selectionStart: 2, selectionEnd: 7 } });
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(button);
  await screen.findByText("Storage full");
  expect(save).toHaveBeenCalledWith("paper", url);
  fireEvent.click(button);
  await screen.findByText("paper");
  expect(screen.getByText("Source · " + url)).toBeTruthy();
  expect(screen.queryByText(/Save selection/)).toBeNull();
});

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

it.each(["ready", "delayed", "typing"])(
  "preserves capture time and focus on return to the list (%s)",
  async (scenario) => {
    const delayed = scenario !== "ready";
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
    let finish!: () => void;
    const pending = new Promise<InboxItem[]>((resolve) => {
      finish = () => resolve([entry]);
    });
    vi.spyOn(ImmersionInbox.prototype, "list")
      .mockResolvedValueOnce(delayed ? [] : [entry])
      .mockImplementation(() => pending);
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
    if (delayed) expect(time()).toBeUndefined();
    const field = screen.getByLabelText("Link or text");
    if (scenario === "typing") field.focus();
    await act(async () => finish());
    expect(time()).toBe(new Date(capturedAt).toISOString());
    expect(document.activeElement).toBe(
      scenario === "typing"
        ? field
        : screen.getByRole("button", { name: /^new\.txt/ }),
    );
  },
);

it("keeps a failed file available to retry or remove", async () => {
  const file = new File(["Synthetic"], "example.txt");
  vi.spyOn(ImmersionInbox.prototype, "list").mockResolvedValue([]);
  const add = vi
    .spyOn(ImmersionInbox.prototype, "add")
    .mockRejectedValueOnce(new DOMException("I/O", "NotReadableError"))
    .mockRejectedValueOnce(Error("Storage full"))
    .mockResolvedValue(item);
  show();
  const choose = screen.getByLabelText("Choose a file");
  fireEvent.change(choose, { target: { files: [file] } });
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("example.txt");
  const retry = screen.getByRole("button", { name: "Retry example.txt" });
  fireEvent.click(retry);
  await screen.findByText(/Storage full/);
  expect(add.mock.calls[1]).toEqual(add.mock.calls[0]);
  fireEvent.click(screen.getByRole("button", { name: "Remove example.txt" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(add).toHaveBeenCalledTimes(2);
});

it("keeps a failed file across previews and clears it on switch", async () => {
  const file = new File(["pending"], "unsaved.txt");
  const props = (scope: string) => (
    <Inbox
      repository={new ReadingRepository(scope)}
      lang="ja"
      onClose={vi.fn()}
      onAdded={vi.fn()}
    />
  );
  const list = vi
    .spyOn(ImmersionInbox.prototype, "list")
    .mockResolvedValue([{ ...item, kind: "PDF", title: "First.pdf" }]);
  vi.spyOn(ImmersionInbox.prototype, "add").mockRejectedValue(Error("Full"));
  vi.spyOn(ImmersionInbox.prototype, "file").mockResolvedValue(
    new File(["%PDF-1.6"], "First.pdf"),
  );
  const view = render(props("first"));
  fireEvent.change(screen.getByLabelText("Choose a file"), {
    target: { files: [file] },
  });
  await screen.findByRole("alert");
  fireEvent.click(await screen.findByText("First.pdf"));
  fireEvent.click(await screen.findByText("Keep in inbox"));
  expect(screen.getByRole("alert").textContent).toContain("unsaved.txt");
  list.mockResolvedValue([]);
  view.rerender(props("second"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText("First.pdf")).toBeNull();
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
