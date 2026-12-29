import type { ReadingQaFixture } from "./readingFixture";
import type { ReadingQaRequest } from "./readingRequests";
export function serveReadingEpisodes(
  fixture: ReadingQaFixture,
  request: ReadingQaRequest,
): Response | Promise<Response> | undefined {
  const {
    capturePreview,
    respond,
    wordDialog,
    fixtureOptions,
    showEpisodes,
    dialogSentence,
    showSidecar,
    showFixture,
    showLanguage,
    showSubtitles,
  } = fixture;
  const { path, method, body, url } = request;
  if (capturePreview && path.includes("/takes")) {
    if (path.endsWith("/takes") && method === "GET")
      return respond({
        libraryId: "qa",
        episodeMaxMs: Math.max(0, ...fixture.captures.map((t) => t.durationMs)),
        takes: fixture.captures,
      });
    if (path.endsWith("/takes/select") && method === "POST") {
      if (fixture.failRebuild) {
        fixture.failRebuild = false;
        return respond({ error: "Fixture rebuild unavailable" }, 503);
      }
      fixture.captures = (body.order as string[]).map((id) => ({
        ...fixture.captures.find((take) => take.takeId === id)!,
        enabled: body.enabled[id],
      }));
      return respond({ ok: true, totalLines: 2, keptDurationMs: 12000 });
    }
    if (method === "DELETE") {
      fixture.captures = fixture.captures.filter(
        (t) => !path.endsWith("/" + t.takeId),
      );
      return respond({ ok: true, totalLines: 2, keptDurationMs: 12000 });
    }
  }
  if (
    wordDialog &&
    url.origin === location.origin &&
    url.pathname.endsWith("/apps/mobile/public/qa-speech-ja.m4a")
  )
    return fetch(url);
  if (wordDialog && path.startsWith("/v2/episodes/")) {
    if (fixtureOptions.has("report")) {
      const words = [
        ["丘", "おか", 0],
        ["灯台", "とうだい", 0],
        ["銀色", "ぎんいろ", 1],
        ["砂浜", "すなはま", 2],
        ["合図", "あいず", 2],
        ["明かり", "あかり", 3],
        ["海", "うみ", 1],
        ["鏡", "かがみ", 1],
        ["夕暮れ", "ゆうぐれ", 0],
      ] as const;
      if (path.endsWith("/synthesis")) {
        const entries = words.map(([lemma, reading, index]) => ({
          lemma,
          reading,
          lineIndexes: [index],
          occurrences: 1,
          pos: "noun",
        }));
        return respond({
          lang: "ja",
          episodeId: showEpisodes[0].id,
          reportableTokens: 105,
          knownTokens: 4,
          wordBox: entries.slice(0, 8),
          new: entries.slice(8),
        });
      }
      if (path.endsWith("/annotated")) return respond({ lines: [] });
      if (path.endsWith("/recap") && method === "POST") {
        return respond({ words: words.slice(1).map(([word]) => word) });
      }
      if (path.endsWith("/recap/audio")) return respond({}, 404);
    }
    if (path.endsWith("/subtitles"))
      return new Response(
        "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nOpening credits.\n\n" +
          "00:00:10.000 --> 00:00:11.000\n猫。\n\n" +
          "00:00:12.000 --> 00:00:13.500\n" +
          (fixtureOptions.has("legacyRuby")
            ? "<ruby>雨<rt>あめ</rt></ruby>が止んだ。雨。"
            : dialogSentence) +
          (fixtureOptions.has("cloudCard") || fixtureOptions.has("legacyRuby")
            ? "\n\n00:00:14.000 --> 00:00:15.500\n道がぬれています。"
            : ""),
      );
    if (path.split("/").length === 4)
      return respond({
        ...showSidecar,
        lines: fixture.records[0].document.sentences.flatMap((s, i) =>
          s.startMs === undefined
            ? []
            : [{ ...s, index: i, sourceStartMs: 10_000 + s.startMs }],
        ),
      });
    return respond({}, 404);
  }
  if (path === "/v2/library/recent-episodes") {
    if (fixtureOptions.has("pagedShows")) {
      const page = Number(url.searchParams.get("after") ?? 0);
      const data = document.body.dataset;
      data.showPages = (data.showPages ?? "") + page;
      if (fixtureOptions.has("failPage") && data.showPages === "012") {
        return respond({}, 503);
      }
      // One long season, a mixed page, then two pages of four shows each.
      const perShow = [24, 2, 6, 6, 3][page];
      const first = [1, 2, 14, 18, 22][page];
      const episodes = Array.from({ length: 24 }, (_, i) => {
        const show = "Series " + (first + Math.floor(i / perShow));
        const title = "S01E" + String(i + 1).padStart(2, "0");
        return {
          ...showEpisodes[0],
          id: show + "/" + title,
          show,
          title,
          showId: show,
          captureId: "capture-" + page + "-" + i,
          createdAtMs: 1000 - (page * 24 + i),
        };
      });
      return respond({ episodes, next: page < 4 ? String(page + 1) : null });
    }
    return respond({
      episodes: showFixture && showLanguage === "ja" ? showEpisodes : [],
      next: null,
    });
  }
  if (path === "/v2/episodes") {
    if (fixtureOptions.has("libraryOffline")) throw Error("Library offline");
    if (fixtureOptions.has("longShelf")) {
      const episodes = Array.from({ length: 36 }, (_, i) => {
        const show = "Series " + String(i + 1).padStart(2, "0");
        return Array.from({ length: i === 32 ? 24 : 1 }, (_, j) => {
          const title = "S01E" + String(j + 1).padStart(2, "0");
          return {
            ...showEpisodes[0],
            show,
            title,
            showId: show,
            id: show + "/" + title,
            captureId: "series-" + i + "-" + j,
          };
        });
      }).flat();
      return respond({ episodes });
    }
    return respond({ episodes: showFixture ? showEpisodes : [] });
  }
  if (showFixture && path.startsWith("/v2/episodes/")) {
    if (fixtureOptions.has("libraryOffline")) throw Error("Library offline");
    if (path.split("/").length === 4) return respond(showSidecar);
    if (path.endsWith("/subtitles")) {
      const track = fixtureOptions.has("updatedTrack")
        ? showSubtitles
            .replace("雨", "<ruby>雨<rt>あめ</rt></ruby>")
            .replace(
              "00:00:22.000 -->",
              "00:00:21.000 --> 00:00:21.900\n" +
                "空を見た。\n\n00:00:22.000 -->",
            )
        : showSubtitles;
      return new Response(track);
    }
    if (path.endsWith("/sync-manifest"))
      return respond({
        capturing: false,
        files: [{ kind: "audio", md5: "a".repeat(32) }],
      });
  }
  return undefined;
}
