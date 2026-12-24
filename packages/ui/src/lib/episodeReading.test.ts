// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import {
  buildEpisodeReading,
  parseEpisodeSubtitles,
  orderedReadingEpisodes,
  nextReadingEpisode,
  readingEpisodeKey,
} from "./episodeReading";
import type { LibraryEpisode } from "./driveLibrary";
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
