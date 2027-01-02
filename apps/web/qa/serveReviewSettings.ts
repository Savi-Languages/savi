import type { ReviewQaFixture } from "./reviewFixture";
import type { ReviewQaRequest } from "./reviewRequests";
export function serveReviewSettings(
  fixture: ReviewQaFixture,
  request: ReviewQaRequest,
): Response | Promise<Response> | undefined {
  const {
    respond,
    pipelineQa,
    nativeFetch,
    morningReview,
    coastReview,
    flashcardLibrary,
    fixtureCardCount,
    decisionPreview,
    changes,
    identityKey,
    identity,
    playerSentence,
    playerTranslation,
    translationCase,
    heldTranscript,
  } = fixture;
  const { path, init, body, url, slowSetup } = request;
  if (path === "/v2/episodes/sample-ep2/takes/select") {
    return respond({ totalLines: 2 });
  }
  if (path === "/v2/episodes/sample-ep2/takes") {
    return respond({
      libraryId: "sample-ep2",
      episodeMaxMs: 5000,
      takes: [1, 2].map((n) => ({
        takeId: "take-" + n,
        createdAtMs: n,
        enabled: true,
        durationMs: 5000,
        coveredRanges: [[0, 5000]],
      })),
    });
  }
  if (
    pipelineQa &&
    (path.startsWith("/v2/watch-review") || path.startsWith("/v2/settings"))
  )
    return nativeFetch(path, init);
  // There is no remote history. Exercise the local checkpoint on reload.
  if (path.startsWith("/v2/playback-positions/"))
    return respond(init?.method === "PUT" ? body : null);
  if (path === "/v2/words/ja/buckets")
    return respond({
      buckets: { 今日: "known", 信用: "known", 秩序: "word_box" },
    });
  if (path === "/v2/words/ja/list")
    return respond({ words: [], total: 0, limit: 100, offset: 0 });
  if (path === "/v2/words/mark-known") {
    document.body.dataset.confirmedWord = body.lemma;
    return respond({ ok: true });
  }
  if (path === "/v2/events" && body.actions?.[0]?.kind === "marked_known") {
    document.body.dataset.confirmedWord = body.actions[0].lemma;
    return respond({ stored: body.actions.length, maxSeq: 1 });
  }
  if (/^\/v2\/review\/[^/]+\/overview$/.test(path)) {
    const start = Number(url.searchParams.get("reviewedSinceMs"));
    const hold = new URLSearchParams(location.search).has("holdOverview");
    const result = respond({
      histogram: [
        { binMin: 0, binMax: 0.5, count: 5 },
        { binMin: 0.5, binMax: 1, count: 2 },
      ],
      reviewedSince:
        start <= morningReview && morningReview <= Date.now() ? 2 : 0,
      backlogSize: hold
        ? 12345
        : coastReview || flashcardLibrary
          ? fixtureCardCount
          : 2,
      throughputPerDay: 2,
      throughputIsDefault: false,
      generatedAt: Date.now(),
    });
    if (!hold) return result;
    return new Promise<Response>((resolve) =>
      document.addEventListener("qa-overview", () => resolve(result), {
        once: true,
      }),
    );
  }
  if (path === "/v2/settings")
    return respond({
      settings: {
        ...(slowSetup ? { review: { value: { sessionSize: 12 } } } : {}),
        saviDailyAdmissions: { value: decisionPreview ? 3 : 20 },
        saviEpisodeDiscoveries: { value: fixture.discoveriesEnabled },
        saviRecordedHistoryComplete: { value: !decisionPreview },
        ...changes,
        mediaIdentity: {
          value: {
            [identityKey]: { schema: 1, source: "sample-targets", identity },
          },
        },
      },
    });
  if (path === "/v2/ai/translate" && body.text === playerSentence)
    return respond({ text: playerTranslation, provider: "fixture" });
  // Scene practice: a transcript that takes long enough to SEE the wait,
  // and a debrief reply that is not usable.
  if (
    path === "/v2/ai/translate" &&
    body.mode === "sentence" &&
    body.text !== "本当ですか？"
  ) {
    document.body.dataset.sentenceTranslation = JSON.stringify(body);
    if (fixture.winterCard && body.text === fixture.line)
      return respond({
        text: "Winter mornings are cold, so they're a little tough.",
        provider: "fixture",
      });
    return respond({ text: "Full sentence in context.", provider: "fixture" });
  }
  if (path === "/v2/ai/translate" && translationCase)
    return (async () => {
      const call = ++fixture.translationCalls;
      document.body.dataset.reviewTranslation = JSON.stringify(body);
      if (call === 1 && translationCase === "hold")
        await new Promise((resolve) =>
          window.addEventListener("qa:release-translation", resolve, {
            once: true,
          }),
        );
      if (call === 1 && translationCase === "retry") return respond({}, 503);
      document.body.dataset.reviewTranslationDone = String(call);
      return respond({
        text: body.mode === "sentence" ? "Is that true?" : "striking",
        provider: "fixture",
      });
    })();
  if (path === "/v2/ai/transcribe")
    return (async () => {
      await (heldTranscript ?? new Promise((r) => setTimeout(r, 1500)));
      return respond({ text: "Quiero comprar un martillo", provider: "qa" });
    })();
  if (path === "/v2/ai/chat")
    return respond({
      text: "I'm sorry, I can't help with that.",
      truncated: false,
      provider: "qa",
      model: "qa",
    });
  if (
    path === "/v2/settings/saviAutoAdmit" &&
    new URLSearchParams(location.search).has("rejectAdmit")
  ) {
    return respond({ error: "Change unavailable" }, 503);
  }
  if (path === "/v2/settings/saviEpisodeDiscoveries")
    fixture.discoveriesEnabled = body.value;
  if (path.startsWith("/v2/settings/") && init?.method === "PUT")
    changes[path.split("/").pop()!] = { value: body.value };
  if (path.startsWith("/v2/settings/"))
    return respond({ value: body.value, updatedAtMs: body.updatedAtMs });
  return undefined;
}
