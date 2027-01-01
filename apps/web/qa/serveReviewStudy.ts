import type { WatchReviewItem } from "../../../packages/ui/src/lib/watchReview";
import type { ReviewQaFixture } from "./reviewFixture";
import { readingEntry, readingTokens } from "./reviewReadings";
import type { ReviewQaRequest } from "./reviewRequests";
export function serveReviewStudy(
  fixture: ReviewQaFixture,
  request: ReviewQaRequest,
): Response | Promise<Response> | undefined {
  const {
    replayGrade,
    singleCard,
    respond,
    shot,
    coastMirror,
    mirrorCard,
    phoneCard,
    html,
    prompt,
    spotifyQa,
  } = fixture;
  const { path, body, init } = request;
  if (fixture.readingsQa) {
    if (path === "/v2/tokenize" && body.text === fixture.line)
      return respond({ tokens: readingTokens });
    if (path.startsWith("/v2/dict/ja/"))
      return respond(readingEntry(decodeURIComponent(path.split("/").pop()!)));
    if (path === "/v2/review/card" && body.term === "明日")
      return respond({
        html:
          '<div class="reading">あした</div>' +
          '<div class="pitch">First occurrence pitch</div>',
        media: {},
        source: "savi",
        enriched: true,
      });
  }
  if (path.endsWith("/screenshot")) return respond({ dataUrl: shot });
  if (path === "/v2/review/card")
    return (async () => {
      if (new URLSearchParams(location.search).get("ai") === "slow") {
        if (!body.enrich && !body.promptOnly)
          return respond({
            html: '<div class="reading">いちじるしい</div>',
            media: {},
            enriched: false,
            source: "savi",
          });
        if (body.enrich)
          await new Promise((resolve) => setTimeout(resolve, 15000));
      }
      return respond({
        html:
          body.term === "鏡" && coastMirror
            ? mirrorCard
            : body.term === "かける"
              ? phoneCard
              : html,
        media: {},
        enriched: true,
        source: "savi",
        prompt,
        instructions: body.instructions ?? "",
        promptStatus: body.promptOnly ? "prepared" : "sent",
      });
    })();
  if (path === "/v2/tokenize")
    return respond({
      tokens: [
        "弁護士",
        "の",
        "信用",
        "と",
        "秩序",
        "を",
        "\n",
        "著しく",
        "低下",
        "させた",
        "んだぞ",
      ].map((text) => ({
        text,
        lemma: text === "著しく" ? "著しい" : text,
        reading: text === "秩序" ? "ちつじょ" : null,
      })),
    });
  if (path === "/v2/ai/translate")
    return respond({ text: "Sample translation" });
  if (decodeURIComponent(path) === "/v2/dict/ja/著しい")
    return respond({
      kanji: [],
      entries: [
        {
          kanji: ["著しい"],
          readings: ["いちじるしい"],
          senses: [{ glosses: ["remarkable"], pos: ["adj-i"] }],
        },
      ],
    });
  if (path.startsWith("/v2/dict/"))
    return respond({
      kanji: [
        {
          kanji: "秩",
          keyword: "regularity",
          on: ["チツ"],
          kun: [],
          components: ["wheat", "lose"],
          communityStory: "A sample RTK memory aid, shown only when expanded.",
        },
        {
          kanji: "序",
          keyword: "preface",
          on: ["ジョ"],
          kun: [],
          components: ["cave", "beforehand"],
        },
      ],
      entries: [
        {
          kanji: ["秩序"],
          readings: ["ちつじょ"],
          senses: [
            {
              glosses: [
                "order",
                "discipline",
                "regularity",
                "system",
                "method",
              ],
              pos: ["noun"],
            },
          ],
        },
      ],
    });
  if (path.startsWith("/v2/watch-review/") && path.endsWith("/targets")) {
    const parent = fixture.items.find(
      ({ id }) => path === `/v2/watch-review/${encodeURIComponent(id)}/targets`,
    );
    if (!parent) return respond({ error: "Unknown review card" }, 404);
    if (init?.method !== "POST") {
      const focuses = fixture.items
        .filter(
          (row) =>
            row.id !== parent.id &&
            !row.dismissed &&
            row.state !== "candidate" &&
            row.learningKind !== "listening" &&
            row.lang === parent.lang &&
            row.episodeId === parent.episodeId &&
            (row.textTiming ?? "timed") === (parent.textTiming ?? "timed") &&
            (parent.textTiming === "untimed"
              ? row.lineText.trim() === parent.lineText.trim()
              : row.lineStartMs === parent.lineStartMs),
        )
        .map((row) => row.focus.trim())
        .filter(Boolean);
      return respond({ focuses: [...new Set(focuses)].sort() });
    }
    const added = body.targets.map((t: { focus: string }, i: number) => ({
      ...parent,
      id: spotifyQa ? `${parent.id}/target:${i}` : `added-${i}`,
      focus: t.focus,
      ...(spotifyQa ? { kind: "learn", meaning: "" } : {}),
    }));
    fixture.items = [...fixture.items, ...added];
    return respond({ items: added });
  }
  if (path.startsWith("/v2/watch-review/") && init?.method === "PUT") {
    const old = fixture.items.find(
      ({ id }) => path === `/v2/watch-review/${encodeURIComponent(id)}`,
    );
    if (old) {
      if (body.rating === "undo_known" && old.feedback === "already_known") {
        const restored: WatchReviewItem = {
          ...old,
          feedback: null,
          state: old.admittedAtMs == null ? "candidate" : "scheduled",
        };
        fixture.items = fixture.items.map((item) =>
          item.id === old.id ? restored : item,
        );
        if (new URLSearchParams(location.search).has("knownSubtitle")) {
          sessionStorage.setItem("qa.undo-known", old.id);
        }
        return respond(restored);
      }
      if (replayGrade) {
        // A lost response after the synthetic server committed the rating.
        // Keep the receipt across a reload to detect a second action ID.
        const key = "qa.episode-receipt";
        const prior = sessionStorage.getItem(key);
        const receipt = JSON.stringify([old.id, body.rating, body.actionId]);
        if (prior && prior !== receipt) {
          document.body.dataset.duplicateRating = "true";
          return respond({}, 409);
        }
        sessionStorage.setItem(key, receipt);
        if (!sessionStorage.getItem("qa.reconnected"))
          throw new TypeError("Reply lost");
        document.body.dataset.replayedId = body.actionId;
      }
      if (singleCard) {
        document.body.dataset.episodeGrade = body.rating;
        document.body.dataset.gradeCount = String(
          Number(document.body.dataset.gradeCount ?? 0) + 1,
        );
      }
      const updated = {
        ...old,
        state: body.rating === "admit" ? "scheduled" : old.state,
        dismissed: body.rating === "dismiss" || old.dismissed,
        feedback:
          body.rating === "already_known" ? "already_known" : old.feedback,
        dueAtMs: Date.now() + 600000,
      };
      fixture.items = fixture.items.map((i) =>
        i.id === old.id ? (updated as WatchReviewItem) : i,
      );
      return respond(updated);
    }
  }
  return undefined;
}
