// @vitest-environment jsdom
import { createElement } from "react";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  revoke: vi.fn(),
  server: "local",
}));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/instances", () => ({
  api: {
    get baseUrl() {
      return mocks.server;
    },
    getSettings: vi.fn(async () => ({
      settings: { saviImmersionMode: { value: "listen" } },
    })),
    putSetting: async (_key: string, value: string) => ({ value }),
  },
}));
vi.mock("../lib/immersion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/immersion")>()),
  immersionLibrary: vi.fn(async () => ({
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
  })),
}));
vi.mock("../lib/audioSource", () => ({
  resolveAudioUrl: vi.fn(async () => ({
    url: "http://localhost/audio",
    revoke: mocks.revoke,
  })),
  resolveSidecar: vi.fn(async () => ({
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
  })),
}));
vi.mock("../lib/watchReview", async (original) => ({
  ...(await original<typeof import("../lib/watchReview")>()),
  watchReviewRequest: mocks.request,
}));
import ImmersionStudio from "./ImmersionStudio";
import { resolveAudioUrl, resolveSidecar } from "../lib/audioSource";
import { api } from "../lib/instances";
import { immersionLibrary } from "../lib/immersion";
afterEach(() => {
  cleanup();
  mocks.server = "local:" + crypto.randomUUID();
  vi.clearAllMocks();
});
it("keeps the dialogue and recording selection when audio fails", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.mocked(resolveAudioUrl).mockRejectedValueOnce(Error("Clip unavailable"));
  const view = render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: "Reveal dialogue" },
      { timeout: 5000 },
    ),
  );
  expect(screen.getByText("準備に手間取った")).toBeTruthy();
  const play = screen.getByRole("button", { name: "Hear the scene" });
  expect((play as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Retry audio" }));
  await waitFor(() => expect((play as HTMLButtonElement).disabled).toBe(false));
  expect(screen.getByText("準備に手間取った")).toBeTruthy();
  expect(vi.mocked(resolveSidecar)).toHaveBeenCalledTimes(1);
  fireEvent.error(view.container.querySelector("audio")!);
  await screen.findByRole("button", { name: "Retry audio" });
  expect((play as HTMLButtonElement).disabled).toBe(true);
});

it("keeps and releases audio independently of the subtitles", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.mocked(resolveSidecar).mockRejectedValueOnce(Error("Missing subtitles"));
  const view = render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  const retry = await screen.findByRole("button", { name: "Retry subtitles" });
  const audio = view.container.querySelector("audio");
  expect(audio).toBeTruthy();
  fireEvent.click(retry);
  await screen.findByRole("button", { name: "Reveal dialogue" });
  expect(view.container.querySelector("audio")).toBe(audio);
  expect(vi.mocked(resolveAudioUrl)).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(mocks.revoke).toHaveBeenCalledTimes(1);
});

it("opens recordings when preferences cannot refresh", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.mocked(api.getSettings).mockRejectedValueOnce(Error("Settings offline"));
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  await screen.findByRole("button", { name: "Reveal dialogue" });
  expect(screen.getByRole("combobox", { name: "Recording" })).toBeTruthy();
});

it("releases audio that finishes loading after leaving practice", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  type Source = Awaited<ReturnType<typeof resolveAudioUrl>>;
  let finish!: (source: Source) => void;
  vi.mocked(resolveAudioUrl).mockImplementationOnce(
    () =>
      new Promise<Source>((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  await screen.findByRole("button", { name: "Reveal dialogue" });
  view.unmount();
  finish({ url: "blob:late-source", revoke: mocks.revoke });
  await waitFor(() => expect(mocks.revoke).toHaveBeenCalledTimes(1));
});

it("can retry an unreachable library without reporting it empty", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.mocked(immersionLibrary).mockResolvedValueOnce({
    episodes: [],
    warnings: ["Drive recordings are unavailable."],
  });
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  const retry = await screen.findByRole("button", {
    name: "Retry recordings",
  });
  expect(screen.queryByText(/No recordings in this language/)).toBeNull();
  fireEvent.click(retry);
  await screen.findByRole("button", { name: "Reveal dialogue" });
  expect(screen.queryByText("Drive recordings are unavailable.")).toBeNull();
});

it(
  "Listen starts with text hidden, reveal is reversible, and an explicit " +
    "bookmark creates no grade",
  async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    mocks.request.mockResolvedValue({
      id: "moment",
      kind: "bookmark",
      bookmarked: true,
    });
    const view = render(createElement(ImmersionStudio, { onBack: () => {} }));
    fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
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
    fireEvent.click(screen.getByRole("button", { name: "Save this moment" }));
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
    await screen.findByText("Moment saved. It has no review deadline.");
    expect(
      screen
        .getByRole("button", { name: "Moment saved" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
    expect(
      screen.queryByText(/Moment saved. It has no review deadline./),
    ).toBeNull();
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
    fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
    await screen.findByRole("button", { name: "Reveal dialogue" });
    fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
    fireEvent.click(
      screen.getByRole("button", { name: /How did they say it/ }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Intention" }), {
      target: { value: "say something took longer" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find examples" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Strong AI is unavailable",
    );
    expect(screen.queryByText("準備に手間取った")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
    fireEvent.click(screen.getByRole("button", { name: /Try a reply/ }));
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
    fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
    await screen.findByRole("button", { name: "Reveal dialogue" });
    fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
    fireEvent.click(
      screen.getByRole("button", { name: /How did they say it/ }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Intention" }), {
      target: { value: "refuse politely" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find examples" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
    fireEvent.click(screen.getByRole("button", { name: /Try a reply/ }));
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
          name: "Give me a situation",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  },
);

it("Explore lets the learner hide dialogue after revealing it", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  await screen.findByRole("button", { name: "Reveal dialogue" });
  fireEvent.click(
    screen.getByRole("button", { name: "Immersion preferences" }),
  );
  fireEvent.click(await screen.findByRole("radio", { name: "Explore" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Close Immersion preferences" }),
  );
  await screen.findByRole("button", { name: "Hide dialogue" });
  fireEvent.click(screen.getByRole("button", { name: "Hide dialogue" }));
  expect(screen.queryByText("準備に手間取った")).toBeNull();
  expect(screen.getByRole("button", { name: "Reveal dialogue" })).toBeTruthy();
});

it("cancels a search during dialogue collection", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  await screen.findByRole(
    "button",
    { name: "Reveal dialogue" },
    {
      timeout: 6000,
    },
  );
  const subtitle = vi.mocked(resolveSidecar);
  const scene = await subtitle.mock.results[0].value;
  let finish!: (value: typeof scene) => void;
  subtitle.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
  fireEvent.click(screen.getByRole("button", { name: /How did they say it/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "Intention" }), {
    target: { value: "decline politely" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Find examples" }));
  await waitFor(() => expect(subtitle).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  await act(async () => finish(scene));
  expect(mocks.request).not.toHaveBeenCalled();
});

it("keeps late bookmark results out of a new activity", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  let finish!: () => void;
  mocks.request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve({ id: "late" });
    }),
  );
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  const save = await screen.findByRole(
    "button",
    {
      name: "Save this moment",
    },
    { timeout: 6000 },
  );
  fireEvent.click(save);
  await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
  fireEvent.click(screen.getByRole("button", { name: /How did they say it/ }));
  await act(async () => finish());
  expect(
    screen.queryByText(/Moment saved. It has no review deadline./),
  ).toBeNull();
  expect(screen.getByRole("textbox", { name: "Intention" })).toBeTruthy();
});
