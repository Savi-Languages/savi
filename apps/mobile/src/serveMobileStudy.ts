import type { MobileQaFixture } from "./qaReviewFixture";
import type { MobileQaRequest } from "./qaReviewRequests";
import { mobileAnkiFixture } from "./qaReviewFixture";
export function serveMobileStudy(
  fixture: MobileQaFixture,
  request: MobileQaRequest,
): Response | Promise<Response> | undefined {
  const { respond, qaImportedSessions } = fixture;
  const { path, init, body, input } = request;
  if (path === "/v2/watch-review/knowledge") {
    if (init?.method === "PUT") {
      mobileAnkiFixture.snapshot = body;
      return respond({ saved: true });
    }
    return respond(
      mobileAnkiFixture.snapshot
        ? {
            available: true,
            observedAtMs: mobileAnkiFixture.snapshot.observedAtMs,
            entries: mobileAnkiFixture.snapshot.entries.length,
          }
        : { available: false },
    );
  }
  if (path === "/v2/study/episode" && body.episodeId === "anki-evidence")
    return respond({
      annotated: {
        lang: "ja",
        lines: body.lines.map((line: { index: number; text: string }) => ({
          index: line.index,
          tokens: [
            {
              text: line.text,
              lemma: line.text.includes("秩序")
                ? "秩序"
                : line.text.includes("雨")
                  ? "雨"
                  : null,
            },
          ],
        })),
      },
      synthesis: {},
    });
  if (path === "/v2/study/episode")
    return respond({
      annotated: {
        lang: "ja",
        lines: [
          {
            index: 0,
            flagLemmas: ["秩序"],
            tokens: [
              { text: "弁護士の信用と", lemma: null },
              {
                text: "秩序",
                lemma: "秩序",
                reading: "ちつじょ",
                bucket: "word_box",
              },
              { text: "を", lemma: null },
            ],
          },
          {
            index: 1,
            flagLemmas: [],
            tokens: [{ text: "著しく低下させたんだぞ。", lemma: null }],
          },
        ],
      },
      synthesis: {
        episodeId: "sample-synced",
        lang: "ja",
        reportableTokens: 2,
        knownTokens: 1,
        new: [],
        wordBox: [
          {
            lemma: "秩序",
            reading: "ちつじょ",
            pos: "noun",
            bucket: "word_box",
            occurrences: 1,
            lineIndexes: [0],
          },
        ],
      },
    });
  if (path === "/v2/ai/translate") {
    if (
      (window as Window & { __qaTranslationFailure?: boolean })
        .__qaTranslationFailure
    )
      return new Response(
        JSON.stringify({ error: "Synthetic translation outage" }),
        { status: 503 },
      );
    return respond({
      text:
        "You significantly undermined the trust and order of the legal " +
        "profession.",
    });
  }
  if (path === "/v2/words/ja/report")
    return respond({ lang: "ja", new: [], wordBox: [] });
  if (path === "/v2/review/ja/session")
    return respond({
      cards: [
        {
          lemma: "秩序",
          direction:
            new URL(String(input), location.origin).searchParams.get("mode") ??
            "comprehension",
          urgency: 1,
          senses: [
            {
              senseKey: "order",
              gloss: "order; discipline",
              generated: false,
              urgency: 1,
              retrievability: 0.5,
            },
          ],
          context: {
            surface: "秩序",
            source: "episode:sample-ep2:line:0",
            atMs: 1,
          },
        },
      ],
      backlogSize: 1,
      throughputPerDay: 1,
      generatedAt: Date.now(),
    });
  if (path === "/v2/events/heard") return respond({ lemmas: 1 });
  if (path === "/v2/events/flag")
    return respond({
      flagged: [{ lemma: "秩序", reading: "ちつじょ", bucket: "word_box" }],
    });
  if (path === "/v2/history/sessions") {
    const params = new URL(String(input), location.origin).searchParams;
    return respond({
      sessions: [...qaImportedSessions.values()].filter(
        (s) =>
          s.startedAtMs >= Number(params.get("fromMs")) &&
          s.startedAtMs < Number(params.get("toMs")),
      ),
    });
  }
  if (path === "/v2/events") {
    for (const session of body.sessions ?? []) {
      if (!session.source?.startsWith("import:netflix:")) continue;
      if (session.engagedMs <= 0 || session.engagedMs > 300000)
        throw Error("CSV QA received an invalid runtime chunk");
      qaImportedSessions.set(session.id, session);
    }
    return respond({
      stored: (body.sessions?.length ?? 0) + (body.actions?.length ?? 0),
      maxSeq: qaImportedSessions.size,
    });
  }
  return undefined;
}
