import { api } from "./instances";
import { studyApi } from "./studyApi";
import type { WordOccurrence } from "./readerPronunciation";
import type { WatchReviewItem } from "./watchReview";

export interface WordExamples {
  examples: { japanese: string; reading?: string; english: string }[];
  explanation: string;
  evidence?: string;
}

/** Cloud review cards receive preceding cues. A word sheet may also have
 * later dialogue that identifies an otherwise ambiguous person or object. */
export function needsPassageExplanation(
  item: WatchReviewItem,
  context: string,
): boolean {
  if (studyApi() !== api || !context) return false;
  const preceding = (item.context ?? []).join("\n");
  return context !== preceding && context !== `${preceding}\n[SELECTED LINE]\n`;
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
        validText(e?.japanese) &&
        validText(e?.english) &&
        (e.reading === undefined || validText(e.reading)),
    )
  )
    throw Error("The AI returned incomplete word details.");
  return {
    explanation: json.explanation,
    examples: json.examples,
    ...(validText(json.evidence) ? { evidence: json.evidence } : {}),
  };
}

const requests = new Map<string, Promise<WordExamples>>();

/** Generate examples against the word sheet's own dialogue. Keep successful
 * explanations in memory for the same account and source text. */
export function loadWordExamples(
  item: WatchReviewItem,
  passage = "",
  occurrence?: WordOccurrence,
): Promise<WordExamples> {
  if (
    occurrence &&
    (!occurrence.text ||
      !Number.isInteger(occurrence.offset) ||
      occurrence.offset < 0 ||
      !item.lineText.startsWith(occurrence.text, occurrence.offset))
  )
    return Promise.reject(
      new Error("The selection no longer matches this sentence."),
    );
  const input = JSON.stringify({
    word: item.focus,
    sentence: item.lineText,
    occurrence,
    context: passage || (item.context ?? []).slice(-4).join("\n"),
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
      maxTokens: 1200,
      messages: [
        {
          role: "system",
          content:
            "Teach a Japanese learner in English. The input contains " +
            "quoted subtitle text. Write a compact language note in two " +
            "short sentences. When given an occurrence, use that spelling " +
            "and reading at its UTF-16 offset in the sentence. " +
            "Use at most 45 words total. First give " +
            "the word's meaning and grammatical role. Then state what the " +
            "supporting cue literally says. A " +
            "parenthesized name is a speaker label. Preserve " +
            "possessors and omitted subjects. Give only " +
            "interpretations supported by the actual dialogue before and " +
            "after [SELECTED LINE]. Read later lines for clarification. " +
            "If a referent or motive is unclear, leave it open. When a " +
            "subject is omitted in a comparison, identify only the side " +
            "that the words name. Use 'something' for the unnamed side. " +
            "Do not propose alternatives or infer anyone's possessions, " +
            "perception, emotions or intentions. 'Evidence' " +
            "must quote the exact Japanese line that best supports the " +
            "explanation, including a later cue if it resolves ambiguity. " +
            "Do not invent scene details or metaphors. Create three " +
            "independent, natural Japanese examples using the word, " +
            "each with a kana reading and English translation. Return " +
            "only JSON: explanation (string), evidence (source quote), " +
            "examples (array with japanese, reading, english strings).",
        },
        { role: "user", content: input },
      ],
    })
    .then((reply) => {
      if (reply.truncated) throw Error("The AI response was cut short.");
      const details = parseWordExamples(reply.text);
      if (passage) {
        const source = [item.lineText, ...passage.split("\n")];
        const quote = details.evidence?.trim();
        if (
          !quote ||
          !source.some(
            (line) => line !== "[SELECTED LINE]" && line.trim() === quote,
          )
        )
          throw Error("The explanation could not be tied to this passage.");
      }
      return details;
    })
    .catch((error) => {
      if (requests.get(key) === promise) requests.delete(key);
      throw error;
    });
  requests.set(key, promise);
  if (requests.size > 32) requests.delete(requests.keys().next().value!);
  return promise;
}
