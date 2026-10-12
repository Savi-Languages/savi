// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  syncLoaded: true,
  syncFailed: false,
  listing: { episodes: [] as unknown[], complete: false },
  loadAudioSync: vi.fn(async () => {}),
  goBack: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("../lib/audioSyncSettings", () => ({
  useAudioSyncLoaded: () => h.syncLoaded,
  useAudioSyncLoadFailed: () => h.syncFailed,
  loadAudioSync: h.loadAudioSync,
}));
vi.mock("../lib/instances", () => ({ api: {} }));
vi.mock("../lib/immersion", () => ({ libraryListing: async () => h.listing }));
vi.mock("../lib/navigation", async (orig) => ({
  ...(await orig<typeof import("../lib/navigation")>()),
  goBack: h.goBack,
  navigate: h.navigate,
}));

import EpisodeResolver from "./EpisodeResolver";

const pending = { page: "relisten" as const, pendingEpisode: { token: "0123456789abcdef", view: "player" as const } };
const flush = () => act(async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
});

beforeEach(() => {
  h.syncLoaded = true;
  h.syncFailed = false;
  h.listing = { episodes: [], complete: false };
  h.loadAudioSync.mockClear();
  h.goBack.mockClear();
  h.navigate.mockClear();
});
afterEach(cleanup);

describe("EpisodeResolver", () => {
  it("Retry reloads a FAILED audio-sync setting before listing again", async () => {
    // Restored tab on a flaky network: the settings load failed, so Drive
    // looks off and the listing is incomplete.
    h.syncFailed = true;
    render(<EpisodeResolver pending={pending} />);
    await flush();
    expect(screen.getByText("Couldn't load your library.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(h.loadAudioSync).toHaveBeenCalledTimes(1);
  });

  it("Retry with settings already loaded just lists again", async () => {
    render(<EpisodeResolver pending={pending} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(h.loadAudioSync).not.toHaveBeenCalled();
  });

  it("Back is real Back (no duplicate history entry), never a replace-navigate", async () => {
    render(<EpisodeResolver pending={pending} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(h.goBack).toHaveBeenCalledTimes(1);
    expect(h.navigate).not.toHaveBeenCalled();
  });
});
