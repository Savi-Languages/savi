// @vitest-environment jsdom
import { createElement } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getJson: vi.fn() }));
vi.mock("../lib/instances", () => ({ api: { getJson: mocks.getJson } }));

import MediaIdentityPicker from "./MediaIdentityPicker";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it(
  "uses an episode number anchored in the recording title after choosing a " +
    "show",
  async () => {
    mocks.getJson
      .mockResolvedValueOnce({
        results: [{ tmdbId: 229302, title: "Trillion Game", year: 2023 }],
      })
      .mockResolvedValueOnce({
        show: { title: "Trillion Game", seasonCount: 1 },
        season: {
          episodes: [
            { episodeNumber: 1, name: "Episode 1", runtimeMinutes: 48 },
            { episodeNumber: 2, name: "Episode 2", runtimeMinutes: 45 },
            { episodeNumber: 3, name: "Episode 3", runtimeMinutes: 45 },
          ],
        },
      });
    const onChoose = vi.fn();
    render(
      createElement(MediaIdentityPicker, {
        tvOnly: true,
        initialTitle: "Trillion Game/S01E01 Episode 1",
        onChoose,
        onCancel: vi.fn(),
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Trillion Game (2023)" }),
    );

    await waitFor(() =>
      expect(onChoose).toHaveBeenCalledWith({
        mediaType: "tv",
        tmdbId: 229302,
        title: "Trillion Game",
        season: 1,
        episode: 1,
        runtimeMinutes: 48,
      }),
    );
    expect(screen.queryByRole("button", { name: /Episode 3/ })).toBeNull();
  },
);
