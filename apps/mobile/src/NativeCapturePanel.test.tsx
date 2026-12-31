// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { wav } from "./nativeCapture.testFixtures";
import NativeCapturePanel from "./NativeCapturePanel";

const bridge = vi.hoisted(() => ({
  status: vi.fn(),
  audio: vi.fn(),
  start: vi.fn(),
  remove: vi.fn(),
  review: vi.fn(() => null),
}));
vi.mock("@capacitor/core", () => ({
  registerPlugin: () => bridge,
  Capacitor: {
    getPlatform: () => "android",
    convertFileSrc: (url: string) => url,
  },
}));
vi.mock("@ui/lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("@ui/lib/navigation", () => ({ navigate: vi.fn() }));
vi.mock("@ui/lib/readingRepository", () => ({ ReadingRepository: class {} }));
vi.mock("@ui/views/ReadingImport", () => ({ default: bridge.review }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function withPanel(
  run: (click: (name: string) => Promise<void>) => Promise<void>,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const url = "capacitor://localhost/private/fixture.wav";
  bridge.audio.mockResolvedValue({ url });
  bridge.status.mockResolvedValue({
    supported: true,
    error: "",
    entries: [
      { id: "A", partNumber: 1, state: "interrupted", durationMs: 1000 },
      { id: "B", partNumber: 2, state: "ready", durationMs: 1000 },
      {
        id: "C",
        partNumber: 3,
        state: "error",
        durationMs: 1000,
        error: "Check available device storage.",
      },
    ].map((e) => ({ createdAt: 1000, error: "", ...e })),
  });
  const fetch = vi.fn(async (src: string, opts?: RequestInit) => {
    if (src !== url || (opts?.method ?? "GET") !== "GET")
      throw Error("Unexpected request");
    const bytes = wav();
    if (bridge.audio.mock.calls.at(-1)?.[0].id === "B") bytes[45] = 42;
    return new Response(bytes);
  });
  vi.stubGlobal("fetch", fetch);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const click = async (name: string) => {
    const el = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.includes(name),
    );
    expect(el?.disabled, name).toBe(false);
    await act(async () => el!.click());
  };
  try {
    await act(async () => root.render(<NativeCapturePanel owner="demo" />));
    await click("Record device audio");
    await click("Part 1");
    await run(click);
    expect(bridge.start).not.toHaveBeenCalled();
    expect(bridge.remove).not.toHaveBeenCalled();
    expect(bridge.review).not.toHaveBeenCalled();
    expect(fetch.mock.calls.length).toBeGreaterThan(0);
    for (const [src, opts] of fetch.mock.calls) {
      expect(src).toBe(url);
      expect(opts?.body).toBeUndefined();
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

it.each(["Preview recording", "Review recording"])(
  "%s explains silence and keeps other parts available",
  async (action) => {
    await withPanel(async (click) => {
      await click(action);
      expect(document.body.textContent).toMatch(/No audible audio.*Check/);
      expect(document.querySelector("audio")).toBeNull();
      const review = document.querySelector("article button.coast-sheet-done");
      expect(review?.hasAttribute("disabled")).toBe(true);
      await click("Part 2");
      await click("Preview recording");
      expect(document.querySelector("audio")).toBeTruthy();
    });
  },
);

it.each(["Preview recording", "Review recording"])(
  "%s keeps the reason a silent recording failed",
  async (action) => {
    await withPanel(async (click) => {
      await click("Part 3");
      await click(action);
      expect(document.body.textContent).toMatch(/No audible audio.*Check/);
      expect(document.body.textContent).toContain("Check available device");
    });
  },
);

it("opens an audible part without starting a capture or upload", async () => {
  await withPanel(async (click) => {
    await click("Part 2");
    await click("Preview recording");
    expect(document.querySelector("audio")).toBeTruthy();
    await click("Delete recording");
    expect(document.querySelector("audio")).toBeNull();
    await click("Keep recording");
  });
});
