import type { WatchReviewItem } from "../../../packages/ui/src/lib/watchReview";
import type { MobileQaFixture } from "./qaReviewFixture";
import type { MobileQaRequest } from "./qaReviewRequests";
export function serveMobileWatchReview(
  fixture: MobileQaFixture,
  request: MobileQaRequest,
): Response | Promise<Response> | undefined {
  const { base, respond, shot, html, prompt } = fixture;
  const { path, init, body, input } = request;
  if (path === "/v2/watch-review/discover")
    return (async () => {
      if (init?.method === "POST") {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        fixture.discoveryUsed = 1;
        fixture.items.push({
          ...base,
          id: "discovery-sample",
          kind: "discovery",
          focus: "信用",
        });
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
  if (path === "/v2/watch-review" && init?.method === "POST") {
    const saved = {
      ...base,
      ...body,
      id: body.id ?? crypto.randomUUID(),
    } as WatchReviewItem;
    fixture.items = [
      ...fixture.items.filter((item) => item.id !== saved.id),
      saved,
    ];
    localStorage.setItem("native-qa-items", JSON.stringify(fixture.items));
    return respond(saved);
  }

  if (path === "/v2/watch-review/episodes")
    return (async () => {
      const params = new URL(String(input), location.origin).searchParams;
      const { legacyShelfPage } =
        await import("../../../packages/ui/src/lib/reviewEpisodeShelf");
      return respond(
        legacyShelfPage(
          fixture.items,
          {
            lang: params.get("lang") ?? "ja",
            all: params.get("all") === "true",
            shows: params.get("shows") === "true",
            q: params.get("q") ?? "",
            show: params.get("show") ?? undefined,
            episode: params.get("episode") ?? undefined,
            after: params.get("after") ?? undefined,
            limit: Number(params.get("limit") ?? 12),
            ids: JSON.parse(params.get("ids") ?? "null") ?? undefined,
          },
          Date.now(),
        ),
      );
    })();
  if (path === "/v2/watch-review")
    return respond({ items: fixture.items, savePausedHovers: true });
  if (path.endsWith("/screenshot")) return respond({ dataUrl: shot });
  if (path === "/v2/review/card")
    return (async () => {
      {
        if (!body.enrich && !body.promptOnly)
          return respond({
            html: '<div class="reading">いちじるしい</div>',
            media: {},
            enriched: false,
            source: "savi",
          });
        if (body.enrich)
          await new Promise((resolve) => setTimeout(resolve, 700));
      }
      return respond({
        html,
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
  if (path.endsWith("/targets")) {
    const added = body.targets.map((t: { focus: string }, i: number) => ({
      ...base,
      id: `added-${i}`,
      focus: t.focus,
    }));
    fixture.items.push(...added);
    return respond({ items: added });
  }
  if (path.startsWith("/v2/watch-review/") && init?.method === "PUT") {
    const old = fixture.items.find((i) =>
      decodeURIComponent(path).endsWith("/" + i.id),
    );
    if (old) {
      const updated = {
        ...old,
        feedback:
          body.rating === "already_known" ? "already_known" : old.feedback,
        dueAtMs: Date.now() + 600000,
      };
      fixture.items = fixture.items.map((i) =>
        i.id === old.id ? (updated as WatchReviewItem) : i,
      );
      localStorage.setItem("native-qa-items", JSON.stringify(fixture.items));
      return respond(updated);
    }
  }
  return undefined;
}
