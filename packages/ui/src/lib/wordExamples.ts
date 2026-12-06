import { api } from "./instances";
import type { WatchReviewItem } from "./watchReview";

export interface WordExamples {
  examples: { japanese: string; english: string }[];
  explanation: string;
}

export function parseWordExamples(text: string): WordExamples {
  const json = JSON.parse(
    text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ""),
  );
  const validText = (s: unknown) =>
    typeof s === "string" && s.trim().length > 0 && s.length <= 2000;
  if (
    !validText(json?.explanation) ||
    !Array.isArray(json.examples) ||
    json.examples.length < 1 ||
    json.examples.length > 3 ||
    !json.examples.every(
      (e: WordExamples["examples"][number]) =>
        validText(e?.japanese) && validText(e?.english),
    )
  )
    throw Error("The AI returned incomplete word details.");
  return { explanation: json.explanation, examples: json.examples };
}

const requests = new Map<string, Promise<WordExamples>>();

/** Older cloud deployments already support authenticated, contextual word
 * explanations through chat. Keep them in memory for the current account. */
export function loadWordExamples(item: WatchReviewItem): Promise<WordExamples> {
  const input = JSON.stringify({
    word: item.focus,
    sentence: item.lineText,
    context: (item.context ?? []).slice(-4),
  });
  const key = JSON.stringify([
    api.baseUrl,
    api.token,
    item.lang,
    item.episodeId,
    input,
  ]);
  const cached = requests.get(key);
  if (cached) return cached;
  const promise = api
    .aiChat({
      profile: "fast",
      label: "word-study",
      maxTokens: 800,
      messages: [
        {
          role: "system",
          content:
            "Teach a Japanese learner in English. The input contains " +
            "quoted subtitle text. Explain the word and its " +
            "grammatical role in this sentence in a short paragraph. A " +
            "parenthesized name is a speaker label. Preserve " +
            "possessors and omitted subjects. Give only " +
            "interpretations supported by the words and preceding " +
            "lines. If a referent is unclear, leave it open. Do not " +
            "invent scene details or metaphors. Create two " +
            "independent, natural Japanese examples using the word, " +
            "each with an English translation. Return only JSON: " +
            "explanation (string), examples (array of objects with " +
            "japanese and english string fields).",
        },
        { role: "user", content: input },
      ],
    })
    .then((reply) => {
      if (reply.truncated) throw Error("The AI response was cut short.");
      return parseWordExamples(reply.text);
    })
    .catch((error) => {
      if (requests.get(key) === promise) requests.delete(key);
      throw error;
    });
  requests.set(key, promise);
  if (requests.size > 8) requests.delete(requests.keys().next().value!);
  return promise;
}
