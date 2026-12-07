// @vitest-environment jsdom
import { createElement } from "react";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({ request: vi.fn(), revoke: vi.fn() }));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/instances", () => ({
  api: {
    getSettings: async () => ({
      settings: { saviImmersionMode: { value: "listen" } },
    }),
    putSetting: async (_key: string, value: string) => ({ value }),
  },
}));
vi.mock("../lib/immersion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/immersion")>()),
  immersionLibrary: async () => ({
    episodes: [
      {
        id: "recording",
        title: "Episode",
        show: "Drama",
        lang: "ja",
        source: "daemon",
      },
    ],
    warnings: [],
  }),
}));
vi.mock("../lib/audioSource", () => ({
  resolveAudioUrl: async () => ({
    url: "http://localhost/audio",
    revoke: mocks.revoke,
  }),
  resolveSidecar: async () => ({
    lines: [
      {
        index: 0,
        text: "準備に手間取った",
        startMs: 0,
        endMs: 2000,
        sourceStartMs: 1000,
      },
      {
        index: 1,
        text: "先に行って",
        startMs: 2000,
        endMs: 3500,
        sourceStartMs: 3100,
      },
    ],
  }),
}));
vi.mock("../lib/watchReview", () => ({ watchReviewRequest: mocks.request }));
import ImmersionStudio from "./ImmersionStudio";
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it(
  "Listen starts with text hidden, reveal is reversible, and an explicit " +
    "bookmark creates no grade",
  async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    mocks.request.mockResolvedValue({ id: "moment" });
    const view = render(createElement(ImmersionStudio, { onBack: () => {} }));
    // The first render resolves the library, settings, and audio in separate
    // effects. Allow a loaded development host to complete that async chain.
    await screen.findByRole(
      "button",
      { name: "Reveal dialogue" },
      { timeout: 5000 },
    );
    expect(screen.queryByText("準備に手間取った")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reveal dialogue" }));
    expect(screen.getByText("準備に手間取った")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide dialogue" }));
    expect(screen.queryByText("準備に手間取った")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Bookmark this moment" }),
    );
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith(
        "",
        "POST",
        expect.objectContaining({
          kind: "bookmark",
          lineStartMs: 1000,
          lineEndMs: 3000,
        }),
      ),
    );
    expect(mocks.request).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(mocks.revoke).toHaveBeenCalled();
  },
);
it(
  "provider failure stays visible and " + "never fabricates scene results",
  async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    mocks.request.mockRejectedValue(new Error("Strong AI is unavailable"));
    render(createElement(ImmersionStudio, { onBack: () => {} }));
    await screen.findByRole("button", { name: "Reveal dialogue" });
    fireEvent.click(screen.getByRole("button", { name: "Find an expression" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Intention" }), {
      target: { value: "say something took longer" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Search my recorded dialogue" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Strong AI is unavailable",
    );
    expect(screen.queryByText("準備に手間取った")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try saying it" }));
    expect(screen.queryByRole("alert")).toBeNull();
  },
);
it(
  "ignores a late search result " + "after moving to speaking practice",
  async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    let resolve!: (v: unknown) => void;
    mocks.request.mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    render(createElement(ImmersionStudio, { onBack: () => {} }));
    await screen.findByRole("button", { name: "Reveal dialogue" });
    fireEvent.click(screen.getByRole("button", { name: "Find an expression" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Intention" }), {
      target: { value: "refuse politely" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Search my recorded dialogue" }),
    );
    await waitFor(() => expect(mocks.request).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Try saying it" }));
    resolve({
      answer: {
        sourceIds: [],
        explanation: "Stale search explanation",
        prompt: "",
        feedback: "",
        alternatives: [],
      },
      model: "test",
    });
    await waitFor(() =>
      expect(screen.queryByText("Stale search explanation")).toBeNull(),
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Give me a situation from this scene",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  },
);

it("Explore lets the learner hide dialogue after revealing it", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  await screen.findByRole("button", { name: "Reveal dialogue" });
  fireEvent.click(screen.getByText(/Viewing mode ·/));
  fireEvent.click(await screen.findByRole("button", { name: "Explore" }));
  await screen.findByRole("button", { name: "Hide dialogue" });
  fireEvent.click(screen.getByRole("button", { name: "Hide dialogue" }));
  expect(screen.queryByText("準備に手間取った")).toBeNull();
  expect(screen.getByRole("button", { name: "Reveal dialogue" })).toBeTruthy();
});
