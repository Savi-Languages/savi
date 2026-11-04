import { describe, expect, it } from "vitest";
import { showGroups } from "./episodeDisplay";
import { buildShowLibrary } from "./showLibrary";
import {
  buildContinuousPlaybackQueue,
  currentShowPlaybackQueue,
} from "./continuousPlaybackQueue";
import { nextReadingEpisode, readingEpisodeKey } from "./episodeReading";
import type { LibraryEpisode } from "./driveLibrary";

function episode(
  id: string,
  captureId: string,
  extra: Partial<LibraryEpisode> = {},
): LibraryEpisode {
  return {
    id,
    captureId,
    title: id.split("/").at(-1)!,
    lang: "ja",
    source: "drive",
    durationMs: 1000,
    lineCount: 1,
    takeCount: 1,
    ...extra,
  };
}

const english = episode("Tagusari Bros/S01E08", "netflix_82772088", {
  show: "Tagusari Bros.",
});
const japanese = episode("田鎖ブラザーズ/S01E09", "netflix_82772089", {
  show: "田鎖ブラザーズ",
});

describe("verified localized show aliases", () => {
  it(
    "joins old Netflix captures across English and Japanese names, even " +
      "offline",
    () => {
      for (const episodes of [
        [english, japanese],
        [japanese, english],
      ]) {
        const groups = showGroups(episodes);
        expect(groups.options).toHaveLength(1);
        expect(groups.keyFor(english)).toBe("netflix:82772069");
        expect(groups.keyFor(japanese)).toBe(groups.keyFor(english));
      }
    },
  );

  it(
    "handles sanitized folders, full-width labels and invisible Netflix " +
      "separators",
    () => {
      const eps = [
        english,
        episode("restored", "ingest:netflix:82772090", {
          show: "ＴＡＧＵＳＡＲＩ　ｂｒｏｓ．",
        }),
        episode("田鎖ブラザーズ/S01E10", "netflix:82772090", {
          show: "田\uFEFF鎖ブラザーズ",
        }),
      ];
      expect(showGroups(eps).options).toHaveLength(1);
    },
  );

  it("merges Black Forceps seasons without collapsing their recordings", () => {
    const eps = [
      episode("ブラックペアン/S01E10", "netflix_81779961"),
      episode("Black Forceps/S02E02", "netflix_81779964"),
    ];
    const before = JSON.stringify(eps);
    expect(buildShowLibrary(eps).shows).toMatchObject([
      { key: "netflix:81779950", episodeCount: 2 },
    ]);
    expect(JSON.stringify(eps)).toBe(before);
  });

  it(
    "never overrides explicit identities or matches a namesake on another " +
      "platform",
    () => {
      const other = episode("Other/S01E01", "netflix_111", {
        show: "Tagusari Bros.",
        showId: "netflix:other",
      });
      const video = episode("Tagusari Bros/S01E01", "youtube_abcdefghijk", {
        show: "Tagusari Bros.",
      });
      const groups = showGroups([english, japanese, other, video]);
      expect(groups.keyFor(other)).toBe("netflix:other");
      expect(groups.keyFor(video)).not.toBe(groups.keyFor(english));
      const flatVideo = { ...video, id: "restored-video" };
      const flatGroups = showGroups([english, flatVideo]);
      expect(flatGroups.keyFor(flatVideo)).not.toBe(flatGroups.keyFor(english));
    },
  );

  it("does not fuzzy-match a sequel or a merely similar title", () => {
    const sequel = episode("Tagusari Bros Returns/S01E01", "netflix_222");
    expect(showGroups([english, sequel]).options).toHaveLength(2);
  });

  it(
    "does not guess a legacy folder's ID when two explicit identities " +
      "share it",
    () => {
      const a = { id: "Erased/1", showId: "anime" };
      const b = { id: "Erased/2", showId: "live" };
      const legacy = { id: "Erased/3" };
      for (const eps of [
        [a, b, legacy],
        [b, a, legacy],
      ]) {
        const groups = showGroups(eps);
        expect(groups.keyFor(legacy)).toBe("Erased");
        expect(groups.options).toHaveLength(3);
      }
    },
  );

  it(
    "keeps the combined card, listening navigation and reading " +
      "next-episode consistent",
    () => {
      const eps = [japanese, english];
      expect(buildShowLibrary(eps).shows[0].episodeCount).toBe(2);
      const queue = buildContinuousPlaybackQueue(eps);
      expect(queue).toEqual([english, japanese]);
      expect(currentShowPlaybackQueue(queue, english)).toEqual(queue);
      expect(
        nextReadingEpisode(
          eps,
          readingEpisodeKey(english),
          "Tagusari Bros",
          "ja",
        )?.episode,
      ).toBe(japanese);
    },
  );
});
