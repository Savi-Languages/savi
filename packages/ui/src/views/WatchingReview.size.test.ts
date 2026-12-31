// @vitest-environment jsdom
import { enter, first, openShow, setup } from "./WatchingReview.testFixtures";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import { readingAccountScope } from "../lib/readingRepository";
import { saveReviewPreferences } from "../lib/reviewPreferences";

const cards = Array.from({ length: 18 }, (_, n) => ({
  ...first,
  id: "card-" + n,
  focus: "Word " + n,
}));
const saved = {
  settings: {
    review: { value: { sessionSize: 12 }, version: 1, updatedAtMs: 1 },
  },
};
afterEach(() => localStorage.clear());

it("uses the account size before opening episode preferences", async () => {
  vi.spyOn(api, "getSettings").mockResolvedValue(saved);
  setup(cards);
  await enter();
  expect(screen.getByText("Item 1 of 12")).toBeTruthy();
});

it("keeps a local language choice ahead of the account size", async () => {
  saveReviewPreferences(readingAccountScope(), "ja", { size: 5 });
  vi.spyOn(api, "getSettings").mockResolvedValue(saved);
  setup(cards);
  await enter();
  expect(screen.getByText("Item 1 of 5")).toBeTruthy();
});

function delaySettings() {
  let resolve!: (value: typeof saved) => void;
  const pending = new Promise<typeof saved>((done) => {
    resolve = done;
  });
  vi.spyOn(api, "getSettings").mockReturnValue(pending);
  return async () => {
    await act(async () => {
      resolve(saved);
    });
  };
}

it("keeps a new choice when the account size arrives late", async () => {
  const respond = delaySettings();
  setup(cards);
  fireEvent.click(screen.getByText("Review preferences"));
  fireEvent.click(screen.getByRole("button", { name: "15" }));
  await respond();
  await enter();
  expect(screen.getByText("Item 1 of 15")).toBeTruthy();
});

it("still opens an episode offline with no saved size", async () => {
  vi.spyOn(api, "getSettings").mockRejectedValue(new Error("Offline"));
  setup(cards);
  await enter();
  expect(screen.getByText("Item 1 of 10")).toBeTruthy();
});

it("lets the learner browse while waiting for the saved set size", async () => {
  const respond = delaySettings();
  setup(cards);
  await openShow();
  const row = await screen.findByRole("button", {
    name: /Review Trillion Game.*Episode 10/,
  });
  expect((row as HTMLButtonElement).disabled).toBe(true);
  await respond();
  expect((row as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(row);
  expect(await screen.findByText("Item 1 of 12")).toBeTruthy();
});

it("ignores a previous account's delayed size", async () => {
  const token = api.token;
  const respond = delaySettings();
  setup(cards);
  await screen.findByRole("button", { name: "Trillion Game" });
  try {
    Object.assign(api, { token: "dev:other" });
    await respond();
  } finally {
    Object.assign(api, { token });
  }
  // A change of owner also hides the first account's shelf.
  const sizes = screen.getByLabelText("Cards per episode set");
  expect(sizes.querySelector('[aria-pressed="true"]')?.textContent).toBe("10");
});

it("allows review when the settings service never responds", async () => {
  delaySettings();
  setup(cards);
  await openShow();
  const row = await screen.findByRole("button", {
    name: /Review Trillion Game.*Episode 10/,
  });
  await waitFor(() => expect((row as HTMLButtonElement).disabled).toBe(false), {
    timeout: 5000,
  });
  fireEvent.click(row);
  expect(await screen.findByText("Item 1 of 10")).toBeTruthy();
});
