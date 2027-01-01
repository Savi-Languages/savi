import { practiceScene } from "./practiceScene";
import type { ReadingQaFixture } from "./readingFixture";
import type { ReadingQaRequest } from "./readingRequests";
export function serveReadingLibrary(
  fixture: ReadingQaFixture,
  request: ReadingQaRequest,
): Response | Promise<Response> | undefined {
  const { fixtureOptions, respond, practiceFixture } = fixture;
  const { wordHistory, firstEncounter } = fixture;
  const { path, method, body, url } = request;
  if (fixtureOptions.has("alignmentRecovery")) {
    if (path === "/v2/reading/tools")
      return respond({ alignment: true, anki: false });
    if (path === "/v2/reading/align" && method === "POST") {
      const ids: string[] = JSON.parse(
        sessionStorage.getItem("savi.qa.alignment-starts") ?? "[]",
      );
      ids.push(body.id);
      sessionStorage.setItem("savi.qa.alignment-starts", JSON.stringify(ids));
      if (ids.length === 1)
        return respond(
          {
            error:
              "Another audiobook is still aligning on this computer. Try " +
              "again later.",
          },
          429,
        );
      return respond({
        state: "done",
        message: "QA alignment complete",
        result: {
          sentences: body.sentences.map((text: string, i: number) => ({
            text,
            startMs: i * 1000,
            endMs: (i + 1) * 1000,
          })),
          aligned: body.sentences.length,
          total: body.sentences.length,
        },
      });
    }
    if (path.startsWith("/v2/reading/align/"))
      return respond({ error: "Alignment job not found" }, 404);
  }
  if (path === "/v2/reading/tools")
    return respond({ alignment: false, anki: false });
  if (path === "/v2/reading/anki")
    return respond(
      { error: "AnkiConnect is unavailable in this isolated QA preview." },
      503,
    );
  if (path === "/v2/settings") return respond({ settings: fixture.settings });
  if (wordHistory && path === "/v2/words/ja/history/clear") {
    if (sessionStorage.getItem("qa.history-fail-clear"))
      return respond({ error: "Unavailable" }, 503);
    if (body.term !== "同じ" || body.through !== firstEncounter + 172800001)
      return respond({ error: "Wrong snapshot" }, 400);
    sessionStorage.setItem("qa.history-cleared", String(body.through));
    return respond({ clearedThrough: body.through });
  }
  if (wordHistory && path === "/v2/words/ja/history") {
    return (async () => {
      if (sessionStorage.getItem("qa.history-offline")) throw Error("Offline");
      if (sessionStorage.getItem("qa.history-hold")) {
        sessionStorage.setItem("qa.history-pending", "yes");
        await new Promise<void>((resolve) =>
          window.addEventListener("qa:release-history", () => resolve(), {
            once: true,
          }),
        );
        sessionStorage.removeItem("qa.history-pending");
      }
      const contact = {
        id: "hear",
        kind: "encounter",
        at: firstEncounter + 180000,
      };
      const recall = {
        id: "grade",
        kind: "rating",
        direction: "comprehension",
        sense: "same",
        meaning: "same",
        rating: 3,
        at: firstEncounter + 86400000,
      };
      return respond({
        asOf: firstEncounter + 172800001,
        clearedThrough:
          Number(sessionStorage.getItem("qa.history-cleared")) || null,
        events:
          body.term === "同じ"
            ? [
                contact,
                recall,
                { id: "reply", kind: "reply", at: firstEncounter + 172800000 },
                contact,
                recall,
              ]
            : [],
      });
    })();
  }
  if (fixtureOptions.has("vocabulary") && path === "/v2/events") {
    const batches = JSON.parse(sessionStorage.getItem("qa.events") ?? "[]");
    batches.push(body);
    sessionStorage.setItem("qa.events", JSON.stringify(batches));
    if (
      fixtureOptions.has("mobileAnki") &&
      body.actions?.[0]?.kind === "marked_known" &&
      sessionStorage.getItem("qa.loseImportReply")
    ) {
      sessionStorage.removeItem("qa.loseImportReply");
      throw Error("Synthetic connection loss after the server saved a word");
    }
    const stored =
      (body.encounters?.length ?? 0) +
      (body.reviews?.length ?? 0) +
      (body.actions?.length ?? 0) +
      (body.sessions?.length ?? 0);
    return respond({ stored, maxSeq: batches.length });
  }
  if (
    fixtureOptions.has("library") &&
    path === "/v2/words/ja/list" &&
    !fixtureOptions.has("vocabulary")
  ) {
    const query = url.searchParams;
    const offset = Number(query.get("offset") ?? 0);
    const limit = Number(query.get("limit") ?? 20);
    const lemmas =
      "灯台 銀色 丘 駅 明かり 砂浜 合図 鏡 夕暮れ 海 雨 猫 学校 道 食事 空 風 夜 星 夢 春 雪 親 旅 森 日 水".split(
        " ",
      );
    const all = Array.from({ length: 178 }, (_, i) => ({
      lemma: lemmas[i] ?? String.fromCodePoint(0x4e00 + i),
      bucket: i < 6 ? "known" : i < 27 ? "word_box" : "new",
      exposures: 4,
      exposureDays: 2,
      lastSeenMs: Date.now() - i * 2000,
      proficiency: 0.44 + i / 400,
      stability: i < 6 ? 25 : 9,
      difficulty: 4,
      retrievability:
        [0.44, 0.48, 0.49, 0.49, 0.51, 0.52, 0.52, 0.53][i] ?? 0.6,
      urgency: 0.68,
      dueAtMs: Date.now() - 60000,
    })).filter(
      (w) =>
        (!query.has("bucket") || w.bucket === query.get("bucket")) &&
        w.lemma.includes(query.get("q") ?? ""),
    );
    if (query.get("sort") === "alpha")
      all.sort((a, b) => a.lemma.localeCompare(b.lemma, "ja"));
    return respond({
      words: all.slice(offset, offset + limit),
      total: all.length,
      offset,
      limit,
      generatedAt: Date.now(),
    });
  }
  if (fixtureOptions.has("vocabulary") && path === "/v2/words/ja/list") {
    return respond({
      words: [],
      total: 0,
      limit: 200,
      offset: 0,
      generatedAt: Date.now(),
    });
  }
  if (fixtureOptions.has("comparePicks") && path === "/v2/words/ja/buckets")
    return respond({
      buckets: fixtureOptions.has("learnedCat")
        ? { 学校: "new", 猫: "known" }
        : { 学校: "known", 猫: "new" },
    });
  if (fixtureOptions.has("vocabulary") && path === "/v2/words/ja/buckets") {
    if (fixtureOptions.has("mobileAnki")) {
      const buckets: Record<string, string> = {
        学校: "known",
        仕事: "word_box",
      };
      const batches = JSON.parse(sessionStorage.getItem("qa.events") ?? "[]");
      for (const batch of batches)
        for (const action of batch.actions ?? [])
          if (action.kind === "marked_known" && action.lang === "ja")
            buckets[action.lemma] = "known";
      const review =
        url.searchParams.get("review") === "true"
          ? { lang: "ja", dueAtMs: {} }
          : undefined;
      return respond({ buckets, review });
    }
    return respond({ buckets: { 学校: "known" } });
  }
  if (practiceFixture && path === "/v2/chat/sessions/s1/turns") {
    return respond({});
  }
  if (practiceFixture && path === "/v2/ai/chat" && body.label === "debrief") {
    return respond({
      text: JSON.stringify({
        summary: "You responded politely with はい、お願いします。",
        notes: [],
      }),
    });
  }
  if (practiceFixture && path === "/v2/chat/sessions") {
    return respond({ sessions: [practiceScene] });
  }
  if (practiceFixture && path === "/v2/chat/sessions/s1") {
    return respond(practiceScene);
  }
  if (
    (practiceFixture || fixtureOptions.has("vocabulary")) &&
    path === "/v2/review/ja/session"
  ) {
    if (practiceFixture && fixture.rejectScenePool) {
      fixture.rejectScenePool = false;
      return respond({}, 400);
    }
    return respond({
      cards: ["学校", "食事"].map((lemma, i) => ({
        lemma,
        direction: "comprehension",
        urgency: 1,
        exploration: i === 1,
        senses: [
          {
            senseKey: "1",
            gloss: i ? "meal" : "school",
            generated: false,
            urgency: 1,
            retrievability: 0.9,
          },
        ],
      })),
      backlogSize: 2,
      throughputPerDay: 2,
      generatedAt: Date.now(),
    });
  }
  if (path.startsWith("/v2/settings/") && method === "PUT") {
    const parts = path.split("/");
    const key = decodeURIComponent(parts[3]);
    let row = body;
    if (parts.length === 5 && parts[4] === "if-version") {
      const previous = fixture.settings[key];
      const version = previous?.version ?? 0;
      if (
        body.expectedVersion !== version ||
        (previous && body.updatedAtMs < previous.updatedAtMs)
      )
        return respond({ error: "Account mix changed" }, 409);
      row = {
        value: body.value,
        updatedAtMs: body.updatedAtMs,
        version: version + 1,
      };
    }
    fixture.settings[key] = row;
    localStorage.setItem(
      "savi.qa.reading.settings",
      JSON.stringify(fixture.settings),
    );
    return respond(row);
  }
  return undefined;
}
