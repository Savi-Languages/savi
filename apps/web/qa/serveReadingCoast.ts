import type { ReadingQaFixture } from "./readingFixture";
import type { ReadingQaRequest } from "./readingRequests";
const triedCatalog = new WeakSet<ReadingQaFixture>();
export function serveReadingCoast(
  fixture: ReadingQaFixture,
  request: ReadingQaRequest,
): Response | Promise<Response> | undefined {
  const { fixtureOptions, respond, forecast } = fixture;
  const { path, url, method, body } = request;
  if (path === "/v2/events" && fixtureOptions.has("pendingCalendar"))
    return respond({ error: "Synthetic upload unavailable" }, 503);
  if (fixtureOptions.has("coastHistory")) {
    if (path === "/v2/history/sessions") return respond({ sessions: [] });
    if (path === "/v2/shows/search") {
      const title = "海辺の手紙";
      const show = { title, tmdbId: 81, mediaType: "tv" };
      return respond({
        results: url.searchParams.get("query") === title ? [show] : [],
      });
    }
    if (path === "/v2/shows/81/season/1") {
      const episodes = [1, 2].map((episodeNumber) => ({
        episodeNumber,
        name: episodeNumber === 1 ? "夕暮れの灯台" : "朝の市場",
        runtimeMinutes: 24,
      }));
      const show = { title: "海辺の手紙", seasonCount: 1 };
      return respond({ show, season: { episodes } });
    }
  }
  if (fixtureOptions.has("coastForecast")) {
    if (fixtureOptions.has("catalogPilot")) {
      const movie = {
        tmdbId: 81,
        title: "Moonlight station",
        year: 2025,
        posterUrl: null,
      };
      if (path === "/v2/media/search") {
        if (!triedCatalog.has(fixture)) {
          triedCatalog.add(fixture);
          return respond({ error: "Catalog unavailable" }, 501);
        }
        const show = {
          ...movie,
          title: "Moonlight " + "Express".repeat(8),
          year: 2024,
        };
        const title = url.searchParams.get("type") === "movie" ? movie : show;
        const term = url.searchParams.get("q")?.toLowerCase();
        return respond({
          results:
            term && title.title.toLowerCase().includes(term) ? [title] : [],
        });
      }
      if (path === "/v2/media/movie/81")
        return respond({
          ...movie,
          genres: [],
          rating: null,
          runtimeMinutes: 98,
        });
    }
    if (path === "/v2/media/simulations")
      return respond({ simulations: fixture.forecastSaved ? [forecast] : [] });
    if (path === "/v2/media/simulations/coast") {
      if (method === "DELETE") fixture.forecastSaved = false;
      return respond(method === "DELETE" ? { ok: true } : forecast);
    }
    if (path.endsWith("/targets"))
      return respond({ topWords: [], episodes: [] });
    if (path === "/v2/media/search") return respond({ results: [forecast] });
    if (path === "/v2/media/tv/81/season/1")
      return respond({
        show: { ...forecast, seasonCount: 1 },
        season: {
          seasonNumber: 1,
          episodes: [1, 2, 3, 4, 5].map((n) => ({
            episodeNumber: n,
            runtimeMinutes: n === 1 ? null : 25,
            name: "Episode " + n,
          })),
        },
      });
    if (
      path === "/v2/media/subtitles" ||
      path === "/v2/media/parse-subtitles"
    ) {
      if (body.episodeNumber === 2 && path === "/v2/media/subtitles")
        return respond({ error: "Missing subtitles" }, 404);
      return respond({
        episodeNumber: body.episodeNumber,
        tokenCount: 197,
        speakingMs: 100000,
        cueCount: 14,
        lemmaCounts: [{ lemma: "鏡", count: 1 }],
        subtitleFileName: "coast.srt",
        source: path.endsWith("parse-subtitles") ? "upload" : "opensubtitles",
      });
    }
    if (path === "/v2/media/simulate")
      return (async () => {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        if (body.episodes?.length !== 5)
          return respond({ error: "Incomplete" }, 400);
        fixture.forecastSaved = true;
        return respond(forecast);
      })();
  }
  if (fixtureOptions.has("coastDrive")) {
    if (path === "/v2/drive/status")
      return respond({
        connected: fixture.driveLinked,
        pendingConfirmation: fixture.drivePending,
        googleEmail: "alex@example.test",
      });
    if (path === "/v2/drive/oauth/start") {
      fixture.drivePending = true;
      return respond({ authUrl: "https://example.test/consent" });
    }
    if (path === "/v2/drive/confirm") {
      fixture.drivePending = false;
      fixture.driveLinked = true;
      return respond({ ok: true, googleEmail: "alex@example.test" });
    }
    if (path === "/v2/drive" && method === "DELETE") {
      fixture.driveLinked = false;
      return respond({ ok: true });
    }
  }
  if (
    fixtureOptions.get("failReading") === "offline" &&
    document.documentElement.dataset.qaReadingRestored !== "true" &&
    (path === "/v2/reading" || path.startsWith("/v2/reading/"))
  )
    throw new TypeError("Reading fixture is offline");
  if (fixtureOptions.has("library") && path.endsWith("/distribution")) {
    const gains = (url.searchParams.get("gainsFrom") ?? "")
      .split(",")
      .map((from, i) => ({
        fromMs: Number(from),
        known: [1, 4, 5, 6][i],
        wordBox: [2, 8, 15, 21][i],
        new: [4, 33, 82, 151][i],
      }));
    const bands = [3, 2, 1, 0, 0, 0, 0, 0].map((known, i) => {
      const newCount = [70, 38, 20, 10, 9, 4, 0, 0][i];
      const wordBox = [9, 5, 4, 2, 1, 0, 0, 0][i];
      return {
        band: i + 1,
        label:
          (i * 1000 + 1).toLocaleString() +
          "–" +
          ((i + 1) * 1000).toLocaleString(),
        startRank: i * 1000 + 1,
        endRank: (i + 1) * 1000 + 1,
        total: 1000,
        known,
        wordBox,
        new: newCount,
        untracked: 1000 - known - wordBox - newCount,
      };
    });
    return respond({
      summary: { known: 6, wordBox: 21, new: 151, tracked: 178, gains },
      bands,
      offList: {
        band: 0,
        label: "Other",
        startRank: 0,
        endRank: 0,
        total: 0,
        untracked: 0,
        known: 0,
        new: 0,
        wordBox: 0,
      },
      supersenses: [
        {
          domain: "noun.location",
          label: "Places",
          known: 3,
          wordBox: 8,
          new: 70,
        },
        {
          domain: "noun.object",
          label: "Objects",
          known: 3,
          wordBox: 13,
          new: 81,
        },
      ],
    });
  }
  if (fixtureOptions.has("library") && path === "/v2/stats/personal") {
    const query = url.searchParams;
    return respond({
      lang: query.get("lang"),
      fromMs: Number(query.get("fromMs")),
      toMs: Number(query.get("toMs")),
      measuredMs: 840000,
      known: 38,
      saved: 7,
      due: 3,
    });
  }
  if (fixtureOptions.has("library") && path === "/v2/stats/engagement") {
    if (fixtureOptions.has("streakDays")) {
      const from = Number(url.searchParams.get("fromMs"));
      const to = Number(url.searchParams.get("toMs"));
      const span = Math.round((to - from) / 86400000);
      const outage =
        span === 640
          ? "olderOffline"
          : span === 90
            ? "recentOffline"
            : "reportOffline";
      if (fixtureOptions.has(outage)) {
        fixtureOptions.delete(outage);
        return respond({ error: "Synthetic history unavailable" }, 503);
      }
      if (span === 640 && fixtureOptions.has("olderOnRefresh")) {
        fixtureOptions.delete("olderOnRefresh");
        fixtureOptions.set("olderOffline", "");
      }
      const n = Math.min(731, Number(fixtureOptions.get("streakDays")));
      const previous = new Date();
      previous.setDate(previous.getDate() - 1);
      const readingWordEncounters =
        fixtureOptions.has("readerCalendar") &&
        url.searchParams.get("includeReading") === "true"
          ? [{ bucketStartMs: previous.setHours(0, 0, 0, 0), count: 12 }]
          : undefined;
      const buckets = Array.from({ length: n }, (_, i) => {
        const date = new Date();
        date.setHours(0, 0, 0, 0);
        date.setDate(date.getDate() - i);
        return {
          bucketStartMs: date.getTime(),
          kind: "watch",
          engagedMs: 1200,
        };
      }).filter((b) => b.bucketStartMs >= from && b.bucketStartMs < to);
      return respond({
        readingWordEncounters,
        buckets,
        bucketMs: 900000,
        topSources: [],
        totals: {
          flashcardMs: 0,
          chatMs: 0,
          watchMs: buckets.length * 1200,
          relistenMs: 0,
          listenMs: 0,
          ambientMs: 0,
        },
      });
    }
    const buckets = [12, 25, 8, 31, 17, 20, 14]
      .flatMap((minutes, index) =>
        ["listen", "watch", "flashcard"].map((kind, slot) => ({
          kind,
          bucketStartMs: Date.now() - (6 - index) * 86400000,
          engagedMs: minutes * [30000, 20000, 10000][slot],
        })),
      )
      .filter((b) => b.bucketStartMs >= Number(url.searchParams.get("fromMs")));
    const total = (kind: string) =>
      buckets
        .filter((b) => b.kind === kind)
        .reduce((n, b) => n + b.engagedMs, 0);
    return respond({
      buckets,
      bucketMs: 3600000,
      topSources: [],
      totals: {
        flashcardMs: total("flashcard"),
        chatMs: 0,
        watchMs: total("watch"),
        relistenMs: 0,
        listenMs: total("listen"),
        ambientMs: 0,
      },
    });
  }
  if (fixtureOptions.has("library") && path === "/v2/review/ja/overview")
    return respond({ backlogSize: 15 });
  return undefined;
}
