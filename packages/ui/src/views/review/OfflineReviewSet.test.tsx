// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../lib/instances";
import { IndexedReadingCache } from "../../lib/reading/cache";
import { startSession } from "../../lib/reviewSession";
import { ReadyReviewSet, SaveReviewSet } from "./OfflineReviewSet";

const cards = startSession([
  {
    lemma: "晴れ",
    direction: "production",
    urgency: 1,
    senses: [
      {
        senseKey: "sun",
        gloss: "sunshine",
        generated: false,
        urgency: 0,
        retrievability: 0.3,
      },
    ],
  },
]);
const copy = { id: "local-copy", savedAt: 1234567, cards: cards.cards };
const cache = IndexedReadingCache.prototype;
const find = (name: string) => screen.findByRole("button", { name });

beforeEach(() => {
  api.setBaseUrl("https://review.example.test");
  api.setToken("dev:offline-review");
  vi.stubGlobal("indexedDB", {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  api.setToken("");
  api.setBaseUrl("");
});

it("keeps the existing set and current session intact", async () => {
  vi.spyOn(cache, "get").mockResolvedValue(copy);
  const add = vi.spyOn(cache, "add");
  const exit = vi.fn();
  render(
    <SaveReviewSet
      lang="ja"
      session={cards}
      checkOwner={vi.fn()}
      exit={exit}
    />,
  );
  fireEvent.click(await find("Save set for offline review"));
  await screen.findByRole("alert");
  expect(add).not.toHaveBeenCalled();
  expect(exit).not.toHaveBeenCalled();
});

it("does not exit a newer session after a delayed write", async () => {
  vi.spyOn(cache, "get").mockResolvedValue(undefined);
  let resolve!: () => void;
  const add = vi.spyOn(cache, "add").mockImplementation(
    () =>
      new Promise<void>((done) => {
        resolve = done;
      }),
  );
  const exit = vi.fn();
  const ui = render(
    <SaveReviewSet
      lang="ja"
      session={cards}
      checkOwner={vi.fn()}
      exit={exit}
    />,
  );
  fireEvent.click(await find("Save set for offline review"));
  await waitFor(() => expect(add).toHaveBeenCalledOnce());
  ui.unmount();
  expect(add.mock.calls[0][2]!()).toBe(false);
  await act(async () => resolve());
  expect(exit).not.toHaveBeenCalled();
});

it("keeps a delayed claim from consuming a set after leaving", async () => {
  vi.spyOn(cache, "get").mockResolvedValue(copy);
  let resolve!: () => void;
  const take = vi.spyOn(cache, "takeIf").mockImplementation(
    () =>
      new Promise<void>((done) => {
        resolve = done;
      }),
  );
  const start = vi.fn();
  const ui = render(<ReadyReviewSet lang="ja" start={start} />);
  fireEvent.click(await find("Start offline review"));
  expect(take).toHaveBeenCalledOnce();
  ui.unmount();
  expect(take.mock.calls[0][1](copy)).toBe(false);
  await act(async () => resolve());
  expect(start).not.toHaveBeenCalled();
});

it("requires removal confirmation and supports keeping the set", async () => {
  vi.spyOn(cache, "get").mockResolvedValue(copy);
  const take = vi.spyOn(cache, "takeIf").mockResolvedValue(copy);
  const start = vi.fn();
  render(<ReadyReviewSet lang="ja" start={start} />);
  fireEvent.click(await find("Remove set"));
  fireEvent.click(await find("Keep set"));
  expect(take).not.toHaveBeenCalled();
  fireEvent.click(await find("Remove set"));
  fireEvent.click(await find("Confirm removal"));
  await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
  expect(take).toHaveBeenCalledOnce();
  expect(start).not.toHaveBeenCalled();
});
