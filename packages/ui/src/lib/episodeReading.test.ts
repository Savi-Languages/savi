// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import {
  buildEpisodeReading,
  episodeRevisionProgress,
  parseEpisodeSubtitles,
  orderedReadingEpisodes,
  latestEpisodeReadings,
  nextReadingEpisode,
  readingEpisodeKey,
} from "./episodeReading";
import type { LibraryEpisode } from "./driveLibrary";
import { emptyReadingProgress, readingSummary } from "./reading";
import type { Sidecar } from "./types";
Object.defineProperty(globalThis, "crypto", { value: webcrypto });
const ep = (title = "S01E02 Episode 2", id = "Show/two"): LibraryEpisode => ({
  id,
  title,
  show: "Show",
  showId: "netflix:123",
  captureId: "capture-2",
  lang: "ja",
  lineCount: 1,
  durationMs: 2000,
  takeCount: 1,
  source: "daemon",
});
const raw =
  "WEBVTT\n\n00:01.000 --> 00:02.000\n猫。\n\n00:05.000 --> " +
  "00:06.000\n犬。\n\n00:09.000 --> 00:10.000\n猫。";
const sidecar: Sidecar = {
  title: "S01E02 Episode 2",
  source: "fixture",
  lang: "ja",
  spans: [],
  lines: [
    { index: 1, text: "犬。", sourceStartMs: 5000, startMs: 100, endMs: 1100 },
  ],
};
describe("episodes as readings", () => {
  it("prefers the newer revision when reading time carries over", async () => {
    const document = await buildEpisodeReading(ep(), sidecar, raw, null);
    const old = readingSummary({
      document,
      progress: { ...emptyReadingProgress(), lastReadAtMs: 10 },
      updatedAtMs: 20,
      version: 1,
    });
    const next = { ...old, id: "replacement", updatedAtMs: 30 };
    expect(latestEpisodeReadings([old, next])).toEqual([next]);
    expect(latestEpisodeReadings([next, old])).toEqual([next]);
    old.progress = { ...old.progress, lastReadAtMs: 40 };
    expect(latestEpisodeReadings([next, old])).toEqual([old]);
  });
  it("keeps ruby guides separate and preserves verified audio", async () => {
    const track =
      "WEBVTT\n\n00:05.000 --> 00:06.000\n" +
      "<ruby>雨<rt>あめ</rt></ruby> &amp; 雪。";
    const line = {
      ...sidecar.lines[0],
      index: 0,
      text: "雨あめ &amp; 雪。",
    };
    const build = (text: string, sourceStartMs = 5000) =>
      buildEpisodeReading(
        ep(),
        {
          ...sidecar,
          lines: [{ ...line, text, sourceStartMs }],
        },
        track,
        "a".repeat(32),
      );
    for (const captured of [line.text, "雨 & 雪。"]) {
      const doc = await build(captured);
      expect(doc.sentences).toEqual([
        {
          text: "雨 & 雪。",
          furigana: [{ word: "雨", reading: "あめ" }],
          sourceCue: { index: 0, startMs: 5000, endMs: 6000 },
          startMs: 100,
          endMs: 1100,
        },
      ]);
      expect(doc.source?.audioCoverage).toBe("complete");
    }
    expect((await build("雨あめの日。")).source?.audioCoverage).toBe("none");
    expect((await build(line.text, 4000)).source?.audioCoverage).toBe("none");
  });
  it("maps bookmarks when a revised track drops the current cue", async () => {
    const document = await buildEpisodeReading(
      ep(),
      sidecar,
      raw,
      "a".repeat(32),
    );
    const old = {
      document,
      version: 3,
      updatedAtMs: 20,
      progress: {
        ...emptyReadingProgress(),
        sentence: 1,
        audioMs: 750,
        bookmarks: [0, 1, 2],
        startedAtMs: 10,
        lastReadAtMs: 20,
      },
    };
    const [first, second, third] = document.sentences;
    const next = { ...document, sentences: [first, third] };
    expect(episodeRevisionProgress(old, next)).toEqual({
      ...old.progress,
      sentence: 0,
      audioMs: 0,
      bookmarks: [0, 1],
    });
    // Both cat passages have identical text but distinct source times.
    const edited = { ...third, text: "猫です。" };
    const moved = { ...document, sentences: [first, edited, second] };
    expect(episodeRevisionProgress(old, moved)).toMatchObject({
      sentence: 2,
      audioMs: 750,
      bookmarks: [0, 1, 2],
    });
    const ambiguous = { ...document, sentences: [edited, edited, second] };
    expect(episodeRevisionProgress(old, ambiguous).bookmarks).toEqual([2]);
  });
  it(
    "keeps full raw text, repeated dialogue and sparse source indexes " +
      "while mapping only verified audio",
    async () => {
      const d = await buildEpisodeReading(ep(), sidecar, raw, "a".repeat(32));
      expect(d.sentences.map((s) => s.text)).toEqual(["猫。", "犬。", "猫。"]);
      expect(d.sentences[0].startMs).toBeUndefined();
      expect(d.sentences[1].startMs).toBe(100);
      expect(d.sentences[1].sourceCue?.startMs).toBe(5000);
      expect(d.source?.audioCoverage).toBe("partial");
      expect(d.id).toBe(
        (
          await buildEpisodeReading(
            { ...ep(), source: "drive" },
            sidecar,
            raw,
            "a".repeat(32),
          )
        ).id,
      );
    },
  );
  it(
    "does not attach wrong text at the " + "same source index or source time",
    async () => {
      const d = await buildEpisodeReading(
        ep(),
        { ...sidecar, lines: [{ ...sidecar.lines[0], text: "wrong" }] },
        raw,
        null,
      );
      expect(d.sentences.every((s) => s.startMs === undefined)).toBe(true);
    },
  );
  it(
    "makes a captured-only reading when the raw track is missing and " +
      "versions changed audio maps",
    async () => {
      const d = await buildEpisodeReading(ep(), sidecar, null, null);
      expect(d.source?.transcriptScope).toBe("captured-only");
      expect(d.sentences[0].sourceCue?.index).toBe(1);
      const changed = await buildEpisodeReading(
        ep(),
        { ...sidecar, lines: [{ ...sidecar.lines[0], startMs: 200 }] },
        null,
        null,
      );
      expect(changed.id).not.toBe(d.id);
      expect(changed.source?.episodeKey).toBe(d.source?.episodeKey);
    },
  );
  it(
    "parses Netflix TTML tick timing, " + "entities, br and mixed VTT metadata",
    () => {
      const t =
        '<tt xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ' +
        'ttp:tickRate="1000"><body><div><p begin="1000t" dur="2s">猫 &amp; ' +
        "<span>犬</span><br/>鳥</p></div></body></tt>";
      expect(parseEpisodeSubtitles(t)).toEqual([
        { index: 0, text: "猫 & 犬 鳥", startMs: 1000, endMs: 3000 },
      ]);
      expect(parseEpisodeSubtitles(raw).length).toBe(3);
      expect(() => parseEpisodeSubtitles("[Script Info]\n[Events]")).toThrow(
        /format/i,
      );
    },
  );
  it(
    "orders numerically, keeps shows/languages separate and labels missing " +
      "successors",
    () => {
      const a = ep("S01E02"),
        b = { ...ep("S01E10", "Show/ten"), captureId: "ten" },
        c = { ...ep("S01E04", "Show/four"), captureId: "four" };
      const other = {
        ...ep("S01E03", "Other/3"),
        showId: "other",
        captureId: "other",
      };
      const translated = {
        ...ep("S01E03", "Show/es"),
        lang: "es",
        captureId: "es",
      };
      expect(orderedReadingEpisodes([b, c, a]).map((x) => x.title)).toEqual([
        "S01E02",
        "S01E04",
        "S01E10",
      ]);
      const next = nextReadingEpisode(
        [b, c, a, other, translated],
        readingEpisodeKey(a),
        "netflix:123",
        "ja",
      );
      expect(next?.episode.id).toBe(c.id);
      expect(next?.label).toContain("Next available");
    },
  );
});

it(
  "keeps an untagged capture identity consistent and follows its live show " +
    "group",
  async () => {
    const current = { ...ep("S01E02"), lang: null };
    const next = { ...ep("S01E03", "Show/three"), captureId: "three" };
    const d = await buildEpisodeReading(current, sidecar, null, null);
    expect(d.source?.episodeKey).toBe(readingEpisodeKey(current));
    expect(d.source?.audioCoverage).toBe("none");
    expect(
      nextReadingEpisode(
        [current, next],
        readingEpisodeKey(current),
        "old-show-key",
        "ja",
      )?.episode.id,
    ).toBe(next.id);
  },
);
