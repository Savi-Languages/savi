import type { ReadingQaFixture } from "./readingFixture";
import type { ReadingQaRequest } from "./readingRequests";
export function serveReadingAssistance(
  fixture: ReadingQaFixture,
  request: ReadingQaRequest,
): Response | Promise<Response> | undefined {
  const {
    respond,
    fixtureOptions,
    localDictionary,
    localStudy,
    dictionarySamples,
  } = fixture;
  const { path, body } = request;
  if (path.startsWith("/v2/dict/")) {
    if (fixture.failDictionaryOnce) {
      fixture.failDictionaryOnce = false;
      return respond({ error: "QA dictionary temporarily unavailable" }, 503);
    }
    if (fixtureOptions.get("emptyDictionary") === "1")
      return respond({ entries: [] });
    if (localDictionary) return localStudy(path);
    const term = decodeURIComponent(path.split("/").pop()!);
    const sample = dictionarySamples[term];
    if (!sample)
      return respond(
        {
          error:
            "This test preview has a limited sample dictionary. Use the " +
            "reading preview with its local dictionary for other words.",
        },
        503,
      );
    return respond({
      lang: "ja",
      term,
      entries: sample
        ? [
            {
              kanji: [term],
              readings: [sample.reading],
              senses: [{ pos: [sample.pos], glosses: [sample.gloss] }],
            },
          ]
        : [],
    });
  }
  if (path === "/v2/review/card") {
    if (fixtureOptions.has("legacyCloud")) return respond({}, 404);
    if (fixtureOptions.has("cardUnavailable")) {
      return respond({}, body.promptOnly && body.defaultPrompt ? 404 : 503);
    }
    if (localDictionary) return localStudy(path, body);
    const sample = dictionarySamples[body.term ?? ""];
    if (body.promptOnly && body.defaultPrompt) {
      if (fixture.failDictionaryOnce) {
        fixture.failDictionaryOnce = false;
        return respond({ error: "QA dictionary temporarily unavailable" }, 503);
      }
      if (fixtureOptions.get("emptyDictionary") === "1") {
        return respond({ html: "<p>No entries</p>", source: "savi" });
      }
      if (!sample) {
        return respond(
          { error: "This preview has a limited sample dictionary." },
          503,
        );
      }
    }
    const detailSample =
      body.term === "雨"
        ? '<div class="section"><div class="section-title">Kanji</div><p>雨 ' +
          "· あめ / ウ · rain</p><p>Original QA mnemonic: drops of rain under " +
          'a cloud.</p></div><div class="section"><div ' +
          'class="section-title">Examples</div><p>雨が降っています。</p><p>It is ' +
          "raining.</p></div>"
        : "";
    return respond({
      html: sample
        ? `<div class="reading">${sample.reading}</div><div ` +
          `class="section"><div class="section-title">Dictionary</div>` +
          `<div class="sense"><span class="pos">${sample.pos}</span>` +
          `<span class="gloss">${sample.gloss}</span>` +
          `</div></div>${detailSample}`
        : "<p>QA preview: no dictionary sample or live AI service for this " +
          "word.</p>",
      enriched: body.enrich === true,
      source: "savi",
      media: {},
      prompt: "Synthetic prompt",
      instructions: "",
    });
  }
  if (path === "/v2/ai/chat" && body.label?.startsWith("reader-"))
    return (async () => {
      if (
        body.label === "reader-question" &&
        fixtureOptions.has("pendingQuestion")
      ) {
        await new Promise<void>((done) => {
          window.addEventListener("qa:finish-answer", () => done(), {
            once: true,
          });
          document.body.dataset.pendingQuestion = "yes";
        });
        document.body.dataset.pendingQuestion = "done";
        if (fixture.failQuestion) {
          fixture.failQuestion = false;
          return respond({ error: "Fixture answer unavailable" }, 500);
        }
      }
      const input = JSON.parse(body.messages.at(-1).content);
      if (
        fixtureOptions.has("pendingTranslation") &&
        body.label !== "reader-question"
      ) {
        document.body.dataset.selectionTranslation =
          input.sentenceTranslation ?? "";
      }
      const text =
        body.label === "reader-question"
          ? JSON.stringify({
              scope: "passage",
              quote: "雨",
              answer: "Read it as ame.",
            })
          : body.label === "reader-phrase"
            ? input.selected === "雨"
              ? "rain"
              : input.selected === "でしょう" &&
                  fixtureOptions.has("clippedDictionaryHit")
                ? "It softens the question to “I wonder”."
                : input.selected === "木の葉"
                  ? "tree leaves\r\n\r\n \r\n\r\n"
                  : input.selected
            : body.label === "reader-fragment"
              ? "This span crosses a word boundary."
              : input.sentence === "雨が止んだ。"
                ? "The rain stopped."
                : "The rain stopped, then rain again.";
      return respond({
        text:
          body.label === "reader-phrase"
            ? JSON.stringify({ meaning: text })
            : body.label === "reader-fragment"
              ? JSON.stringify({
                  meaning: fixtureOptions.has("clippedDictionaryHit")
                    ? "I wonder what it is called."
                    : input.selected,
                  fragment: text,
                })
              : text,
        truncated: false,
        provider: "fixture",
        model: "qa",
      });
    })();
  if (path === "/v2/ai/chat" && body.label === "word-study") {
    const input = JSON.parse(body.messages.at(-1).content);
    const following = input.context.split("[SELECTED LINE]\n")[1];
    return respond({
      text: JSON.stringify({
        explanation: "雨 is the subject of this sentence.",
        evidence: following?.trim().split("\n")[0] || input.sentence,
        examples: [
          {
            japanese: "大雨です。",
            reading: "おおあめです。",
            english: "It is raining heavily.",
          },
        ],
      }),
      truncated: false,
      provider: "fixture",
    });
  }
  if (path === "/v2/ai/translate")
    return (async () => {
      if (fixtureOptions.has("legacyRuby"))
        document.body.dataset.translationContext = body.context;
      if (fixtureOptions.has("pendingTranslation")) {
        const state = document.body.dataset;
        state.translationRequests = String(
          Number(state.translationRequests ?? 0) + 1,
        );
        await new Promise<void>((resolve) =>
          window.addEventListener("qa:finish-translation", () => resolve(), {
            once: true,
          }),
        );
      }
      const translations: Record<string, string> = {
        "夕暮れになると、父はいつも丘の上の灯台へ向かった。":
          "At dusk, my father always headed for the lighthouse on the hill.",
        "そこから見える海は、まるで銀色の鏡のようだった。":
          "From there, the sea looked just like a silver mirror.",
        銀色の鏡: "a silver mirror",
        "木の葉に、小さな水の玉が光っていた。私はゆっくり歩いて、朝の空気を吸い込んだ。1":
          "Tiny drops of water glistened on the leaves. " +
          "I walked slowly, breathing in the morning air.",
        "雨が止んだ。": "The rain stopped.",
        "雨が止んだ。雨。": "The rain stopped, then rain again.",
        "雨あめが止んだ。雨。": "The rain stopped, then rain again.",
        雨: "rain",
        "ありがとうございます！ よろしくお願いします":
          "Thank you! I look forward to working with you.",
      };
      const translation = translations[body.text];
      return translation
        ? respond({ text: translation, provider: "fixture" })
        : respond(
            {
              error:
                "QA preview: no translation sample for this passage. Live AI " +
                "is disabled.",
            },
            503,
          );
    })();
  return undefined;
}
