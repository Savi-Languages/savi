import * as shelf from "../../../packages/ui/src/lib/reviewEpisodeShelf";
import type { ReviewQaFixture } from "./reviewFixture";
import type { ReviewQaRequest } from "./reviewRequests";
export function serveReviewCollection(
  fixture: ReviewQaFixture,
  request: ReviewQaRequest,
): Response | Promise<Response> | undefined {
  const { base, respond, qaActivity, legacyReview, changes, decisionPreview } =
    fixture;
  const { replayGrade } = fixture;
  const { path, init, body, url } = request;
  if (path === "/v2/watch-review/discover")
    return (async () => {
      if (init?.method === "POST") {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        fixture.discoveryUsed = 1;
        fixture.items = [
          ...fixture.items,
          {
            ...base,
            id: "discovery-sample",
            kind: "discovery",
            focus: "信用",
          },
        ];
        return respond({
          status: "complete",
          added: 1,
          summary: "One useful gap found; no need to fill the allowance.",
          picks: [
            {
              id: "discovery-sample",
              rank: 1,
              focus: "信用",
              reason:
                "Useful when discussing trust in people and institutions.",
              frequency: [
                {
                  lemma: "信用",
                  episodeCount: 3,
                  priorExposureDays: 2,
                  dictionary: { common: true, newspaperRankBand: [1001, 1500] },
                },
              ],
            },
          ],
        });
      }
      return respond({
        enabled: fixture.discoveriesEnabled,
        used: fixture.discoveryUsed,
        limit: 10,
        remaining: 10 - fixture.discoveryUsed,
        resetsAtMs: Date.now() + 86400000,
      });
    })();
  if (path === "/v2/events/heard" || path === "/v2/events/heard-once") {
    const headers = new Headers(init?.headers);
    if (
      request.surface === "current-audio" &&
      (headers.get("authorization") !== "Bearer " + request.qaSession ||
        headers.has("x-savi-account"))
    ) {
      return respond({ error: "Unauthenticated playback" }, 401);
    }
    qaActivity.heard.push(body);
    window.dispatchEvent(new CustomEvent("qa:heard-cue", { detail: body }));
    return respond({ ok: true, eventId: body.eventId, lemmas: 1 });
  }
  if (path === "/v2/events") {
    if (fixture.singleCard && body.reviews?.length) {
      const log = document.body.dataset;
      log.mixedGrades = JSON.stringify([
        ...JSON.parse(log.mixedGrades ?? "[]"),
        ...body.reviews.map((review: { rating: number }) => review.rating),
      ]);
    }
    if (replayGrade && body.encounters?.[0]?.source === "review:episode") {
      if (!sessionStorage.getItem("qa.reconnected"))
        throw new TypeError("Offline");
      const log = document.body.dataset;
      log.contactId = body.encounters[0].id;
      log.contactCount = String(Number(log.contactCount ?? 0) + 1);
    }
    qaActivity.sessions.push(
      ...(Array.isArray(body.sessions) ? body.sessions : []),
    );
    return respond({ accepted: 1 });
  }
  if (path === "/v2/watch-review/episodes") {
    if (legacyReview) return respond({}, 404);
    if (fixture.preparingPages > 0) {
      fixture.preparingPages--;
      return respond({ preparing: true, episodes: [], items: [], next: null });
    }
    const params = url.searchParams;
    return respond(
      shelf.legacyShelfPage(
        fixture.items,
        {
          lang: params.get("lang") ?? "ja",
          all: params.get("all") === "true",
          shows: params.get("shows") === "true",
          q: params.get("q") ?? "",
          show: params.get("show") ?? undefined,
          episode: params.get("episode") ?? undefined,
          after: params.get("after") ?? undefined,
          ids: JSON.parse(params.get("ids") ?? "null") ?? undefined,
          limit: Number(params.get("limit") ?? 12),
        },
        Date.now(),
      ),
    );
  }
  if (path === "/v2/watch-review/activity")
    return respond({
      aiDecisions: [],
      backgroundEnabled: false,
      contentProgress: [],
      dailyLimit: changes.saviDailyAdmissions?.value ?? 3,
      workerHealth: "healthy",
      workerReady: true,
    });
  if (
    path === "/v2/watch-review" &&
    init?.method === "POST" &&
    (body.reason === "Saved while listening" ||
      body.reason === "Generated from episode")
  ) {
    const saved = { ...body, id: "suggestion-" + fixture.items.length };
    fixture.items = [...fixture.items, saved];
    const log = document.body.dataset;
    const prior = JSON.parse(log.savedSuggestions ?? "[]");
    log.savedSuggestions = JSON.stringify([...prior, body]);
    return respond(saved);
  }
  if (path === "/v2/watch-review")
    return (async () => {
      if (new URLSearchParams(location.search).has("holdSaved"))
        await new Promise((resolve) =>
          window.addEventListener("qa:release-saved", resolve, { once: true }),
        );
      return respond({
        items: fixture.items,
        savePausedHovers: true,
        aiDecisions: decisionPreview
          ? fixture.items.map((item, index) => ({
              ...item,
              checkedAtMs: Date.UTC(2026, 5, 12, 12) - index,
              status: "saved",
              evidence: [
                {
                  lemma: item.focus,
                  surface: item.focus,
                  status: "New",
                  reviews: 0,
                  priorExposureDays: 0,
                },
              ],
            }))
          : [],
      });
    })();
  return undefined;
}
