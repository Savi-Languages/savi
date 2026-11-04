import { describe, expect, it } from "vitest";
import type { LibraryEpisode } from "./driveLibrary";
import {
  buildContinuousPlaybackQueue,
  continuousShowKey,
  currentShowPlaybackQueue,
  nextContinuousEpisode,
} from "./continuousPlaybackQueue";

function episode(
  id: string,
  options: Partial<LibraryEpisode> = {},
): LibraryEpisode {
  return {
    id,
    title: id,
    lang: "ja",
    lineCount: 1,
    durationMs: 1_000,
    takeCount: 1,
    source: "daemon",
    ...options,
  };
}

describe("continuous playback queue", () => {
  it(
    "plays forward within each show, then advances through Re-listen show " +
      "order",
    () => {
      const olderShow = [
        episode("Older/S01E02", {
          show: "Older",
          showId: "older",
          createdAtMs: 20,
        }),
        episode("Older/S01E01", {
          show: "Older",
          showId: "older",
          createdAtMs: 10,
        }),
      ];
      const newerShow = [
        episode("Newer/S01E02", {
          show: "Newer",
          showId: "newer",
          createdAtMs: 40,
        }),
        episode("Newer/S01E01", {
          show: "Newer",
          showId: "newer",
          createdAtMs: 30,
        }),
      ];

      expect(
        buildContinuousPlaybackQueue([...olderShow, ...newerShow]).map(
          (ep) => ep.id,
        ),
      ).toEqual([
        "Newer/S01E01",
        "Newer/S01E02",
        "Older/S01E01",
        "Older/S01E02",
      ]);
    },
  );

  it("scopes visible episode navigation to the current show", () => {
    const firstShow = [
      episode("First/S01E01", {
        show: "First",
        showId: "first",
        createdAtMs: 10,
      }),
      episode("First/S01E02", {
        show: "First",
        showId: "first",
        createdAtMs: 20,
      }),
    ];
    const secondShow = [
      episode("Second/S01E01", {
        show: "Second",
        showId: "second",
        createdAtMs: 30,
      }),
      episode("Second/S01E02", {
        show: "Second",
        showId: "second",
        createdAtMs: 40,
      }),
      episode("Second/S01E03", {
        show: "Second",
        showId: "second",
        createdAtMs: 50,
      }),
    ];
    const queue = buildContinuousPlaybackQueue([...firstShow, ...secondShow]);

    expect(
      currentShowPlaybackQueue(queue, secondShow[1]).map((ep) => ep.id),
    ).toEqual(["Second/S01E01", "Second/S01E02", "Second/S01E03"]);
    expect(
      currentShowPlaybackQueue(queue, firstShow[0]).map((ep) => ep.id),
    ).toEqual(["First/S01E01", "First/S01E02"]);
  });

  it("keeps standalone recordings as their own shows", () => {
    const film = episode("film", { title: "A film", createdAtMs: 50 });
    const series = episode("Series/S01E01", {
      show: "Series",
      showId: "series",
      createdAtMs: 40,
    });

    expect(buildContinuousPlaybackQueue([series, film])).toEqual([
      film,
      series,
    ]);
    expect(continuousShowKey([series, film], film)).toBe("episode:film");
    expect(continuousShowKey([series, film], series)).toBe("series");
  });

  it(
    "wraps forever after the final episode, " + "including a one-item library",
    () => {
      const first = episode("Show/S01E01", { show: "Show", createdAtMs: 1 });
      const second = episode("Show/S01E02", { show: "Show", createdAtMs: 2 });
      const queue = buildContinuousPlaybackQueue([second, first]);

      expect(nextContinuousEpisode(queue, first)).toBe(second);
      expect(nextContinuousEpisode(queue, second)).toBe(first);
      expect(nextContinuousEpisode([first], first)).toBe(first);
    },
  );

  it("does not invent a successor when the current recording is absent", () => {
    const current = episode("missing");
    expect(nextContinuousEpisode([episode("other")], current)).toBeUndefined();
  });
});
