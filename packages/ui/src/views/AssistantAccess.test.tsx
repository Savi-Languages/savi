// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import AssistantAccess from "./AssistantAccess";
import { notifyKnowledgeChanged } from "../lib/knowledgeChanges";
import { indexPassage } from "../lib/transcriptSearch";

const mocks = vi.hoisted(() => ({
  poll: vi.fn(),
  words: vi.fn(),
  library: vi.fn(),
  open: vi.fn(),
  navigate: vi.fn(),
  account: "dev:learner",
}));
vi.mock("../lib/instances", () => ({
  api: {
    baseUrl: "http://127.0.0.1",
    get token() {
      return mocks.account;
    },
    wordsList: mocks.words,
  },
}));
vi.mock("../lib/readingRepository", () => ({
  ReadingRepository: class {
    scope = mocks.account;
    async listCached() {
      return { books: [] };
    }
  },
  readingAccountScope: () => mocks.account,
}));
vi.mock("../lib/assistantConnection", () => ({
  pairedConnection: async () => mocks.poll,
  hex: () => "fixture",
}));
vi.mock("../lib/libraryPassages", () => ({
  localPassages: mocks.library,
  passageDestination: mocks.open,
}));
vi.mock("../lib/navigation", () => ({ navigate: mocks.navigate }));

const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const opener = () =>
  screen.queryByRole("button", { name: "Open cited moment" });
const next = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
const request = {
  name: "search_library",
  query: "猫",
  offset: 0,
  id: "query",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  mocks.account = "dev:learner";
  mocks.poll.mockResolvedValue({});
  mocks.library.mockResolvedValue({
    sources: [
      {
        title: "Demo",
        id: "id",
        lines: [
          indexPassage({ text: "猫", startMs: 1000, endMs: 2000 }, 0, "ja"),
        ],
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function start(label: RegExp = /Transcript excerpts/) {
  render(<AssistantAccess lang="ja" />);
  expect((button("Create connection code") as HTMLButtonElement).disabled).toBe(
    true,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: label }));
  click("Create connection code");
  await act(async () => {
    click("Connect");
  });
}

async function selectCitation() {
  mocks.poll
    .mockResolvedValueOnce({ request })
    .mockImplementationOnce(async (_signal, _check, reply) => ({
      highlight: reply.answer.rows[0].ref,
    }));
  await start();
  expect(opener()).toBeTruthy();
  expect(mocks.open).not.toHaveBeenCalled();
}

it("discards an older selection when the next link expired", async () => {
  await selectCitation();
  mocks.poll.mockResolvedValueOnce({ highlight: "expired" });
  await next();
  expect(opener()).toBeNull();
  expect(screen.getByRole("status").textContent).toMatch(/expired/i);
});

it("stops immediately when the learner changes accounts", async () => {
  await selectCitation();
  act(() => {
    mocks.account = "dev:second";
    notifyKnowledgeChanged();
  });
  expect(opener()).toBeNull();
  expect(screen.queryByRole("button", { name: "Revoke access" })).toBeNull();
  await next();
  expect(mocks.poll).toHaveBeenCalledTimes(2);
});

it("cancels a pending citation when the learner revokes access", async () => {
  await selectCitation();
  let resolve!: (route: unknown) => void;
  mocks.open.mockImplementationOnce(
    () =>
      new Promise((finish) => {
        resolve = finish;
      }),
  );
  click("Open cited moment");
  click("Revoke access");
  await act(async () => {
    resolve({ page: "reading" });
  });
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(opener()).toBeNull();
  await next();
  expect(mocks.poll).toHaveBeenCalledTimes(2);
});

it("returns a login hint while keeping cloud details private", async () => {
  mocks.words.mockRejectedValue({ status: 401, message: "private detail" });
  mocks.poll.mockResolvedValueOnce({
    request: { ...request, name: "review_summary" },
  });
  await start(/Cloud vocabulary/);
  expect(mocks.poll.mock.calls[1][2]).toEqual({
    id: "query",
    answer: { failure: "login" },
  });
  expect(screen.getByRole("status").textContent).toMatch(/sign in/i);
  expect(screen.getByRole("status").textContent).not.toContain("private");
});

it("reports a missing library and permits a later retry", async () => {
  mocks.library.mockResolvedValueOnce({ sources: [], incomplete: true });
  mocks.poll.mockResolvedValueOnce({ request });
  await start();
  expect(mocks.poll.mock.calls[1][2]).toEqual({
    id: "query",
    answer: { failure: "library" },
  });
  mocks.poll.mockResolvedValueOnce({ request });
  await next();
  expect(mocks.poll.mock.calls[3][2].answer.rows[0].quote).toBe("猫");
});

it("does not access an unselected category", async () => {
  mocks.poll.mockResolvedValueOnce({
    request: { ...request, name: "review_summary" },
  });
  await start();
  expect(mocks.words).not.toHaveBeenCalled();
  expect(mocks.poll.mock.calls[1][2].answer).toBeUndefined();
  expect(screen.queryByRole("textbox", { name: "Connection code" })).toBeNull();
});
