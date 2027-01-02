import type { WatchReviewItem } from "../../../packages/ui/src/lib/watchReview";
import type { ReviewQaFixture } from "./reviewFixture";
import type { ReviewQaRequest } from "./reviewRequests";
export function serveReviewStudy(
  fixture: ReviewQaFixture,
  request: ReviewQaRequest,
): Response | Promise<Response> | undefined {
  const {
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
  if (fixture.winterCard) {
    if (path.endsWith("/screenshot")) return respond({});
    if (path === "/v2/tokenize")
      return respond({
        tokens: [
          "冬",
          "の",
          "朝",
          "は",
          "寒い",
          "ので、",
          "少し",
          "辛い",
          "です。",
        ].map((text) => ({ text, lemma: text })),
      });
    if (path === "/v2/review/card")
      return respond({
        source: "savi",
        media: {},
        enriched: false,
        html:
          '<div class="reading">さむい</div>' +
          '<div class="section"><div class="section-title">Meanings</div>' +
          '<div class="sense"><span class="pos">adj-i</span>' +
          '<span class="gloss">cold (e.g. weather)</span></div>' +
          '<div class="sense"><span class="pos">adj-i</span>' +
          '<span class="gloss">uninteresting (e.g. a joke)</span>' +
          "</div></div>" +
          '<div class="section"><div class="section-title">Kanji</div>' +
          '<div class="kanji-block"><span class="kanji-char">寒</span>' +
          '<span class="kanji-meaning">cold</span>' +
          '<div class="kanji-reading-row">' +
          '<span class="kanji-reading-label">音</span>' +
          '<span class="kanji-reading-chip">カン</span></div>' +
          '<div class="kanji-reading-row">' +
          '<span class="kanji-reading-label">訓</span>' +
          '<span class="kanji-reading-chip">さむ.い</span></div>' +
          '<div class="kanji-examples">例 寒さ（さむさ）、寒波（かんぱ）</div>' +
          "</div></div>" +
          '<div class="section"><div class="section-title">読み方</div>' +
          '<div class="furigana"><ruby>冬<rt>ふゆ</rt></ruby>の朝は' +
          "<ruby>寒<rt>さむ</rt></ruby>いので、少し" +
          "<ruby>辛<rt>つら</rt></ruby>いです。</div></div>",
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
