import { describe, expect, it } from "vitest";
import { generatedTile, initialsOf, youtubeThumbnail } from "./showTile";

describe("generatedTile", () => {
  it("is deterministic — a show keeps its tile forever", () => {
    const a = generatedTile("netflix:80209013", "Go! Live Your Way");
    const b = generatedTile("netflix:80209013", "Go! Live Your Way");
    expect(a).toEqual(b);
  });

  it("separates near-identical keys from the same platform", () => {
    // The realistic collision risk: consecutive Netflix ids. A naive charCode
    // sum would put these on almost the same hue.
    const tiles = ["80209013", "80209014", "80209015", "80209016"].map(
      (id) => generatedTile(`netflix:${id}`, "Show").background,
    );
    expect(new Set(tiles).size).toBe(4);
  });

  it(
    "keeps hues clear of the accent so " + "a tile never reads as a control",
    () => {
      for (let i = 0; i < 200; i++) {
        const bg = generatedTile(`netflix:${800000 + i}`, "Show").background;
        const hues = [...bg.matchAll(/hsl\((\d+)/g)].map((m) => Number(m[1]));
        for (const h of hues) {
          expect(h).toBeGreaterThanOrEqual(0);
          expect(h).toBeLessThan(360);
          const nearAccent = h >= 196 && h <= 214;
          expect(nearAccent).toBe(false);
        }
      }
    },
  );

  it("stays dark enough to sit in the grid", () => {
    for (let i = 0; i < 100; i++) {
      const bg = generatedTile(`k${i}`, "Show").background;
      for (const m of bg.matchAll(/hsl\(\d+ (\d+)% (\d+)%\)/g)) {
        expect(Number(m[1])).toBeLessThanOrEqual(45);
        expect(Number(m[2])).toBeLessThanOrEqual(27);
      }
    }
  });
});

describe("initialsOf", () => {
  it("takes the first letters of the first two words", () => {
    expect(initialsOf("Go! Live Your Way")).toBe("GL");
    expect(initialsOf("breaking bad")).toBe("BB");
  });

  it("takes two letters from a single word", () => {
    expect(initialsOf("Dark")).toBe("DA");
  });

  it("keeps two glyphs for CJK, where a single letter carries nothing", () => {
    expect(initialsOf("進撃の巨人")).toBe("進撃");
    expect(initialsOf("사랑의 불시착")).toBe("사랑");
  });

  it("ignores punctuation-only fragments", () => {
    expect(initialsOf("— Ted Lasso")).toBe("TL");
    expect(initialsOf("S.W.A.T.")).toBe("SW");
  });
  it("keeps an apostrophe inside a title word", () => {
    expect(initialsOf("Pan's Labyrinth")).toBe("PL");
    expect(initialsOf("Howl’s Moving Castle")).toBe("HM");
  });

  it("never returns empty", () => {
    expect(initialsOf("")).toBe("?");
    expect(initialsOf("   ")).toBe("?");
  });
});

describe("youtubeThumbnail", () => {
  it("recovers the video id from a sanitized capture id", () => {
    expect(youtubeThumbnail("youtube_dQw4w9WgXcQ")).toBe(
      "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
    );
  });

  it("accepts ids containing the sanitizer-safe characters", () => {
    expect(youtubeThumbnail("youtube_a-B_c1D2e3F")).toContain(
      "/vi/a-B_c1D2e3F/",
    );
  });

  it("rejects anything that isn't exactly an 11-character YouTube id", () => {
    expect(youtubeThumbnail("youtube_short")).toBeNull();
    expect(youtubeThumbnail("youtube_waytoolongforanid")).toBeNull();
    expect(youtubeThumbnail("netflix_80209013")).toBeNull();
    expect(youtubeThumbnail(null)).toBeNull();
    expect(youtubeThumbnail(undefined)).toBeNull();
    expect(youtubeThumbnail("")).toBeNull();
  });
});
