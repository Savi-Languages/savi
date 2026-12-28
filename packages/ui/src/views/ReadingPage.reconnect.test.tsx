// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ReadingPage, { useReadingLibraryState } from "./ReadingPage";
function Library() {
  const state = useReadingLibraryState(true);
  return <ReadingPage {...state} />;
}

const mocks = vi.hoisted(() => ({
  enabled: false,
  sync: vi.fn(),
  list: vi.fn(),
}));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/transcriptSyncSettings", () => ({
  useTranscriptSync: () => ({ enabled: mocks.enabled }),
}));
vi.mock("../lib/readingRepository", () => ({
  readingAccountScope: () => "fixture",
  readingAccessDenied: () => false,
  ReadingRepository: class {
    list = mocks.list;
    syncAll = mocks.sync;
  },
}));
vi.mock("./ReadingImport", () => ({ default: () => null }));
vi.mock("./ReadingAudioStatus", () => ({ default: () => null }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.enabled = false;
});

it.each([true, false])(
  "retries only once after live opt-in during reconnect (%s)",
  async (enabled) => {
    let finish!: () => void;
    mocks.sync.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    mocks.list.mockResolvedValue({ books: [] });
    const view = render(<Library />);
    await act(async () => {});
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(mocks.sync).toHaveBeenCalledTimes(1);
    mocks.enabled = enabled;
    view.rerender(<Library />);
    view.rerender(<Library />);
    expect(mocks.sync).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(mocks.sync).toHaveBeenCalledTimes(enabled ? 2 : 1);
  },
);
