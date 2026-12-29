// @vitest-environment jsdom
import {
  setup,
  enter,
  mocks,
  first,
  second,
  openShow,
  grade,
  other,
} from "./WatchingReview.testFixtures";
import { createElement } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import WatchingReview from "./WatchingReview";

it(
  "lets the learner mark an item already known before revealing or opening " +
    "more options",
  async () => {
    setup();
    await enter();
    const known = screen.getByRole("button", { name: "I already know this" });
    expect(known.closest("details")).toBeNull();
    expect(screen.queryByText("Hello")).toBeNull();
    fireEvent.click(known);
    await screen.findByRole("heading", { name: "Second moment" });
    const writes = mocks.request.mock.calls.filter((c) => c[1] === "PUT");
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe("/first");
    expect(writes[0][2].rating).toBe("already_known");
  },
);
it("returns a known target to the current episode set", async () => {
  setup([first, second]);
  mocks.request.mockImplementation(async (_path, method, body) => {
    if (method !== "PUT") return { items: [first, second] };
    return body.rating === "already_known"
      ? { ...first, state: "bookmark", feedback: "already_known" }
      : first;
  });
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "I already know this" }));
  await screen.findByRole("heading", { name: "Second moment" });
  fireEvent.click(screen.getByRole("button", { name: "Return to learning" }));
  await screen.findByRole("heading", { name: "First moment" });
  const writes = mocks.request.mock.calls.filter((call) => call[1] === "PUT");
  expect(writes.map(([_path, _method, body]) => body.rating)).toEqual([
    "already_known",
    "undo_known",
  ]);
  expect(writes.map(([path]) => path)).toEqual(["/first", "/first"]);
});

it(
  "starts with naturally sorted episodes and counts instead of a global " +
    "practice card",
  async () => {
    setup();
    expect(
      screen.queryByRole("button", { name: /^Review Trillion Game/ }),
    ).toBeNull();
    await openShow();
    const list = await screen.findByRole("list", { name: "Trillion Game" });
    await waitFor(() => {
      const rows = Array.from(list.querySelectorAll("li > button"));
      expect(
        rows.map((row) => row.querySelector("strong")?.textContent),
      ).toEqual(["Episode 2", "Episode 10"]);
      expect(rows[1].textContent).toContain("2 items");
    });
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.queryByText("Today’s practice")).toBeNull();
    expect(screen.queryByText("Saved from watching")).toBeNull();
  },
);
it(
  "reviews each ready episode item once without crossing into another " +
    "episode",
  async () => {
    setup();
    await enter();
    expect(screen.getByText("Item 1 of 2")).toBeTruthy();
    await grade();
    await screen.findByRole("heading", { name: "Second moment" });
    expect(screen.getByText("Item 2 of 2")).toBeTruthy();
    await grade();
    await screen.findByRole("heading", { name: "Session complete" });
    expect(screen.getAllByText(/2 words reviewed/).length).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { name: "Other episode" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
    expect(
      await screen.findByRole("button", {
        name: /Review Trillion Game.*Episode 2/,
      }),
    ).toBeTruthy();
  },
);
it(
  "does not advance on failure and " + "reuses the grade action ID on retry",
  async () => {
    setup();
    let attempts = 0;
    mocks.request.mockImplementation(async (_p = "", method = "GET") => {
      if (method !== "PUT")
        return { items: [first, second], savePausedHovers: false };
      if (++attempts === 1)
        throw Object.assign(Error("Rejected"), { status: 409 });
      return { ...first, dueAtMs: Date.now() + 600000 };
    });
    await enter();
    await grade();
    await screen.findByRole("heading", { name: "Second moment" });
    await grade();
    await screen.findByRole("alert");
    expect(screen.getByText("Item 2 of 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /I remembered it/ }));
    await screen.findByRole("heading", { name: "Second moment" });
    const writes = mocks.request.mock.calls.filter((c) => c[1] === "PUT");
    expect(writes[0][2].actionId).toBe(writes[1][2].actionId);
    expect(writes).toHaveLength(2);
  },
);
it("rates a candidate directly without an admission step", async () => {
  const candidate = { ...first, state: "candidate" };
  setup([candidate]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  expect(
    screen.queryByRole("button", { name: "Add this moment to review" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /I remembered it/ }));
  await screen.findByRole("heading", { name: "Session complete" });
  expect(mocks.request.mock.calls.some((c) => c[1] === "PUT")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
  await screen.findByRole("button", { name: "Back to shows" });
  expect(mocks.request.mock.calls.find((c) => c[1] === "PUT")?.[2].rating).toBe(
    "episode_good",
  );
});
it("retries the same grade after reply and storage failure", async () => {
  setup([first]);
  await enter();
  await grade();
  await screen.findByRole("heading", { name: "Session complete" });
  const back = () => screen.getByRole("button", { name: "Back to episodes" });
  const undo = () => screen.queryByRole("button", { name: "Undo last rating" });
  expect(undo()).toBeTruthy();
  const applied = new Set<string>();
  mocks.enqueue.mockRejectedValueOnce(new Error("Storage full"));
  mocks.request.mockImplementation(async (path, method, body) => {
    if (method !== "PUT") return { items: [first] };
    expect(path).toBe("/first");
    if (!applied.has(body.actionId)) {
      applied.add(body.actionId);
      throw new TypeError("Lost response");
    }
    return { ...first, dueAtMs: Date.now() + 600000 };
  });
  fireEvent.click(back());
  await screen.findByRole("alert");
  expect(undo()).toBeNull();
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  expect(screen.queryByRole("article")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry last rating" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  fireEvent.click(back());
  await screen.findByRole("button", { name: "Back to shows" });
  const writes = mocks.request.mock.calls.filter((c) => c[1] === "PUT");
  expect(writes).toHaveLength(2);
  expect(writes[1][2]).toEqual(writes[0][2]);
  expect(applied.size).toBe(1);
});
it("still allows undo after an explicit grade rejection", async () => {
  setup([first]);
  await enter();
  await grade();
  await screen.findByRole("heading", { name: "Session complete" });
  mocks.request.mockRejectedValueOnce(
    Object.assign(new Error("Rejected"), { status: 409 }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
  await screen.findByRole("alert");
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  await screen.findByRole("button", { name: /I remembered it/ });
  expect(mocks.enqueue).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
});
it("offers undo with the episode totals and restores the answer", async () => {
  setup([first]);
  await enter();
  await grade();
  const heading = await screen.findByRole("heading", {
    name: "Session complete",
  });
  const undo = screen.getByRole("button", { name: "Undo last rating" });
  expect(heading.closest(".due-finish")?.contains(undo)).toBe(true);
  fireEvent.click(undo);
  await screen.findByRole("button", { name: /I remembered it/ });
  expect(mocks.request.mock.calls.filter((c) => c[1] === "PUT")).toEqual([]);
  expect(mocks.enqueue).not.toHaveBeenCalled();
});
it("skips locally without rating the learner", async () => {
  setup([first]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  await screen.findByRole("heading", { name: "Session complete" });
  expect(screen.getAllByText(/1 skipped/).length).toBeGreaterThan(0);
  expect(mocks.request.mock.calls.some((c) => c[1] === "PUT")).toBe(false);
});
it(
  "keeps the session finite during " + "background additions and removals",
  async () => {
    let refresh: (() => void) | undefined;
    vi.spyOn(window, "setInterval").mockImplementation(((
      cb: TimerHandler,
      delay?: number,
    ) => {
      if (delay === 60_000) refresh = cb as () => void;
      return 1;
    }) as typeof window.setInterval);
    setup([first, other]);
    await enter();
    mocks.request.mockResolvedValue({
      items: [other, second],
      savePausedHovers: false,
    });
    await act(async () => refresh?.());
    await screen.findByRole("heading", { name: "Session complete" });
    expect(screen.queryByRole("heading", { name: "Other episode" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Second moment" })).toBeNull();
  },
);
it("searches saved episodes separately from recordings", async () => {
  setup([{ ...first, dismissed: true }, other]);
  await openShow();
  expect(screen.queryByRole("button", { name: "All saved" })).toBeNull();
  expect(
    screen.getByRole("searchbox", { name: "Find an episode" }),
  ).toBeTruthy();
  expect(mocks.library).not.toHaveBeenCalled();
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "ＴＲＩＬＬＩＯＮ" } });
  expect(
    await screen.findByRole("button", {
      name: /Review Trillion Game.*Episode 2/,
    }),
  ).toBeTruthy();
  fireEvent.change(search, { target: { value: "missing" } });
  expect(await screen.findByText("No matching episodes.")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /Review Trillion Game/ }),
  ).toBeNull();
});
it(
  "ignores S in editors, during composition, " +
    "repeats and modified shortcuts",
  async () => {
    setup([first]);
    await enter();
    for (const tag of ["input", "textarea", "select", "div"]) {
      const editor = document.createElement(tag);
      if (tag === "div") editor.setAttribute("contenteditable", "true");
      document.body.append(editor);
      fireEvent.keyDown(editor, { key: "s" });
      editor.remove();
    }
    for (const options of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { repeat: true },
      { isComposing: true },
    ])
      fireEvent.keyDown(window, { key: "s", ...options });
    expect(mocks.reviewAudio).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
    fireEvent.keyDown(window, { key: "s" });
    expect(mocks.reviewAudio).not.toHaveBeenCalled();
  },
);

it(
  "keeps a remembered card out after leaving, syncing and remounting until " +
    "it is due",
  async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    let rows = [first];
    mocks.request.mockImplementation(async (_path = "", method = "GET") => {
      if (method === "PUT") {
        rows = [{ ...first, dueAtMs: now + 86400000 }];
        return rows[0];
      }
      return { items: rows, savePausedHovers: false };
    });
    const view = render(createElement(WatchingReview, { onBack: () => {} }));
    await enter();
    await grade();
    await screen.findByRole("heading", { name: "Session complete" });
    fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
    const row = await screen.findByRole("button", {
      name: /Review Trillion Game.*Episode 10, 0 items ready/,
    });
    expect((row as HTMLButtonElement).disabled).toBe(true);
    expect(row.textContent).toContain("Next review");
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect((row as HTMLButtonElement).disabled).toBe(true));
    view.unmount();
    const reloaded = render(
      createElement(WatchingReview, { onBack: () => {} }),
    );
    await openShow();
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: /Review Trillion Game.*Episode 10/,
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true),
    );
    reloaded.unmount();
    now += 86400000;
    render(createElement(WatchingReview, { onBack: () => {} }));
    await enter();
    expect(screen.getByRole("heading", { name: "First moment" })).toBeTruthy();
  },
);
it("excludes future scheduled cards but includes new candidates", async () => {
  setup([
    { ...first, dueAtMs: Date.now() + 86400000 },
    { ...second, state: "candidate", dueAtMs: 8e15 },
  ]);
  await enter();
  expect(screen.queryByRole("heading", { name: "First moment" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Second moment" })).toBeTruthy();
  expect(screen.getByText("Item 1 of 1")).toBeTruthy();
});

it(
  "does not let an older background " + "refresh overwrite a saved rating",
  async () => {
    let refresh: (() => void) | undefined;
    vi.spyOn(window, "setInterval").mockImplementation(((
      cb: TimerHandler,
      delay?: number,
    ) => {
      if (delay === 60_000) refresh = cb as () => void;
      return 1;
    }) as typeof window.setInterval);
    setup([first]);
    await enter();
    let resolve!: (v: unknown) => void;
    const graded = { ...first, dueAtMs: Date.now() + 86400000 };
    mocks.request.mockImplementation(async (path = "", method = "GET") => {
      if (method === "PUT") return graded;
      if (new URL(path, "http://localhost").searchParams.has("ids"))
        return new Promise((r) => {
          resolve = r;
        });
      return { items: [graded], savePausedHovers: false };
    });
    act(() => {
      void refresh?.();
    });
    await grade();
    await screen.findByRole("heading", { name: "Session complete" });
    await act(async () => resolve({ items: [first], savePausedHovers: false }));
    fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
    const gradedRow = await screen.findByRole("button", {
      name: /Review Trillion Game.*Episode 10, 0 items ready/,
    });
    expect((gradedRow as HTMLButtonElement).disabled).toBe(true);
  },
);

it("keeps untimed bookmarks usable without playback", async () => {
  setup([{ ...first, lineStartMs: 0, lineEndMs: 0 }]);
  await enter();
  expect(
    screen.queryByRole("button", { name: /Play episode audio/ }),
  ).toBeNull();
  expect(screen.queryByText(/^Episode line at/)).toBeNull();
  expect(screen.getByRole("button", { name: "Show answer" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "s" });
  expect(mocks.reviewAudio).not.toHaveBeenCalled();
});

it("shows progress on the known button and sends a single write", async () => {
  setup();
  await enter();
  let done!: (row: unknown) => void;
  mocks.request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  const button = screen.getByRole("button", { name: "I already know this" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.textContent).toMatch(/Marking/);
  expect(mocks.request.mock.calls.filter((c) => c[1] === "PUT")).toHaveLength(
    1,
  );
  await act(async () =>
    done({ ...first, feedback: "already_known", state: "bookmark" }),
  );
  await screen.findByRole("heading", { name: "Second moment" });
});
