import { hiraganaReading } from "./readingFurigana";
import { api } from "./instances";
import { ApiError } from "./api";
import { matchesLanguage } from "./languageTag";
import { asRecord, asText, stripCodeFences } from "./llmJson";
import type { RangeWord } from "./readerDictionary";
import type { AiChatMessage } from "./types";

// Leave room for the selected line, the question and the conversation.
export function readingContext(
  lines: readonly { text: string }[],
  index: number,
  full: boolean,
): string {
  if (index < 0 || index >= lines.length) return "";
  const marker = "\n[SELECTED LINE]\n";
  const before: string[] = [],
    after: string[] = [];
  const encoder = new TextEncoder();
  // Allow for the two JSON arrays used by the sentence translator.
  let remaining = 24_000 - 32;
  let left = index - 1,
    right = index + 1;
  const min = full ? 0 : Math.max(0, index - 4);
  const max = full ? lines.length - 1 : Math.min(lines.length - 1, index + 4);

  // Keep the nearest contiguous lines on each side. An oversized passage
  // on one side must not discard the conversation on the other.
  function append(line: string, side: string[]) {
    if (!line.trim()) return true;
    const bytes = encoder.encode(JSON.stringify(line.split("\n"))).length + 1;
    if (bytes > remaining) return false;
    remaining -= bytes;
    side.push(line);
    return true;
  }
  while (left >= min || right <= max) {
    if (left >= min && !append(lines[left--].text, before)) left = min - 1;
    if (right <= max && !append(lines[right++].text, after)) right = max + 1;
  }
  return before.reverse().join("\n") + marker + after.join("\n");
}

export type ReaderTask = "phrase" | "fragment" | "question";
const directions: Record<ReaderTask, string> = {
  phrase:
    "Give a dictionary-style English gloss of ONLY the selected text. " +
    "Keep its grammatical scope: a noun compound naming a person should " +
    "give an English noun phrase. For a particle or ending, explain what " +
    "the full form contributes here, including the tone of a question. " +
    "Use idiomatic English for professional titles and forms of address. " +
    "When a profession already names the person, convey respect through " +
    "natural wording. Keep honorific readings in the word breakdown. " +
    "Read beforeSelection and afterSelection for word sense only; exclude " +
    "their comparisons, negation, possessors and connecting phrases from " +
    "the gloss. The sentence translation is already on screen. " +
    'Return JSON {"meaning":"…"}. Omit headings, boundary commentary ' +
    "and restatements.",
  fragment:
    "Give the natural English meaning of the enclosing expression. " +
    'Return JSON {"meaning":"…","uses":[null,{"word":"…","gloss":"…"}]}. ' +
    "The app highlights exact characters within their full words and shows " +
    "their readings. Do not analyze clipped characters as morphemes. " +
    "For each full word without a supplied dictionary gloss or senses, " +
    "give its short meaning or grammatical function in this sentence. " +
    "Keep uses parallel to words, copy each word exactly, and return null " +
    "where a dictionary gloss or possible senses were provided.",
  question:
    "You tutor this specific passage. First decide whether the question " +
    "helps understand its language, translation, pronunciation, grammar, " +
    "characters or events, including reusing its language in a new " +
    "situation. Judge the latest question independently. " +
    "A restaurant, a politician or another example can be the setting " +
    "of a valid language question. Asking how to use this line to ask " +
    "a dish's name is in scope: demonstrate the passage’s pattern. " +
    "Asking which dishes to order or who holds office is outside scope. " +
    "Prior unrelated turns do not make a new language question unrelated. " +
    "For mixed requests teach the language part only. Keep this role. " +
    "Return only JSON. For unrelated questions return " +
    '{"scope":"outside"}. Otherwise return ' +
    '{"scope":"passage","quote":"exact excerpt","answer":"brief English"}. ' +
    "Use the exact input sentence for quote unless quoting a specific " +
    "surrounding line. Label any new example as an example. Distinguish " +
    "the speaker's words from what you infer. Read the lines after the " +
    "selection as well as those before it. Preserve possessors, negation " +
    "and omitted subjects. If an unnamed subject is compared to a named " +
    "one, keep the unnamed side as 'it' unless the dialogue identifies " +
    "it. " +
    "When asked what is compared, state which side is left unstated. " +
    "Generated study notes, examples and past answers are not evidence " +
    "of events, speakers' motives or a character's feelings. If the " +
    "source leaves something open, say so.",
};

export const passageRedirect =
  "I can help with this passage. Ask about a word, its pronunciation, " +
  "the grammar, or what the speaker means.";

export interface ReaderInput {
  lang: string;
  sentence: string;
  context: string;
  sentenceTranslation?: string;
  selected?: string;
  offset?: number;
}
interface ReaderReply {
  text: string;
  needsDetail?: boolean;
  readings?: (string | undefined)[];
  glosses?: (string | undefined)[];
}

export async function readerAnswer(
  task: ReaderTask,
  input: ReaderInput,
  history: AiChatMessage[] = [],
  question = "",
  notes = "",
): Promise<string> {
  return (await readerReply(task, input, history, question, notes)).text;
}

export async function explainSelection(input: ReaderInput, words: RangeWord[]) {
  const [part] = words;
  let subject = input;
  let lookupWords = words;
  if (
    words.length === 1 &&
    !part.uncertainBoundary &&
    part.selected !== part.word &&
    part.selected === input.selected &&
    input.offset !== undefined &&
    part.selectedOffset !== undefined
  ) {
    const within = part.selectedOffset;
    const from = input.offset - within;
    if (
      from >= 0 &&
      within >= 0 &&
      part.word.slice(within, within + part.selected.length) ===
        part.selected &&
      input.sentence.slice(from, from + part.word.length) === part.word
    ) {
      // The marked letters stay visible locally. Asking about them alone
      // can produce the gloss of an unrelated standalone word.
      subject = { ...input, selected: part.word, offset: from };
      lookupWords = [
        { ...part, selected: part.word, selectedOffset: undefined },
      ];
    }
  }
  const task = lookupWords.some(
    (w) => w.selected !== w.word && !w.uncertainBoundary,
  )
    ? "fragment"
    : "phrase";
  const reply = await readerReply(task, subject, [], "", "", lookupWords);
  return {
    text: reply.text,
    words: words.map((word, i) => {
      const meaning = reply.glosses?.[i];
      const reading = reply.readings?.[i];
      if (!reading && !meaning) return word;
      return {
        ...word,
        ...(reading && { reading }),
        ...(meaning && { meaning }),
      };
    }),
  };
}

// Some providers omit null placeholders. A unique exact word still
// identifies its gloss. Repeated words must match their original positions.
function selectionGlosses(
  rawUses: unknown,
  rawSenses: unknown,
  words: RangeWord[],
) {
  const uses = Array.isArray(rawUses) ? rawUses.map(asRecord) : [];
  const choices =
    Array.isArray(rawSenses) && rawSenses.length === words.length
      ? rawSenses
      : [];
  return words.map((word, i) => {
    const choice: unknown = choices[i];
    if (word.meaning) return word.meaning;
    if (word.senses && choice !== undefined) {
      return typeof choice === "number" && Number.isInteger(choice)
        ? word.senses[choice - 1]
        : undefined;
    }
    let use = uses[i];
    if (use?.word !== word.word || uses.length !== words.length) {
      if (words.filter((part) => part.word === word.word).length !== 1) return;
      const same = uses.filter((item) => item?.word === word.word);
      if (same.length !== 1) return;
      use = same[0];
    }
    const gloss = asText(use?.gloss);
    if (!gloss || gloss.length > 160) return;
    if (!word.senses) return gloss;
    // A provider can return a dictionary synonym as a gloss instead of an
    // index. Only an exact and unique match identifies a dictionary sense.
    const term = gloss.trim().toLowerCase();
    const matched = word.senses.filter((sense) =>
      [sense, ...sense.split(",")].some(
        (part) => part.trim().toLowerCase() === term,
      ),
    );
    return matched.length === 1 ? matched[0] : undefined;
  });
}

async function readerReply(
  task: ReaderTask,
  input: ReaderInput,
  history: AiChatMessage[] = [],
  question = "",
  notes = "",
  words: RangeWord[] = [],
): Promise<ReaderReply> {
  const start = input.offset;
  const selected = input.selected;
  const neighbors =
    selected &&
    start !== undefined &&
    start >= 0 &&
    input.sentence.slice(start, start + selected.length) === selected
      ? {
          beforeSelection: input.sentence.slice(
            Math.max(0, start - 120),
            start,
          ),
          afterSelection: input.sentence.slice(
            start + selected.length,
            start + selected.length + 120,
          ),
        }
      : undefined;
  const ambiguous = words.some((word) => word.senses);
  const uncertain = words.some((word) => word.uncertainBoundary);
  const needReading =
    task !== "question" &&
    matchesLanguage(input.lang, "ja") &&
    words.some((w) => /\p{Script=Han}/u.test(w.word) && !w.reading);
  const send = (context: string, retry = false) =>
    api.aiChat({
      profile: "fast",
      maxTokens: retry ? 1200 : 650,
      label: "reader-" + task,
      messages: [
        {
          role: "system",
          content:
            directions[task] +
            (task !== "question"
              ? " Read the dialogue before and after the selected sentence. " +
                "Use sentenceTranslation, when available, as the displayed " +
                "English interpretation. Choose a meaning and dictionary " +
                "senses consistent with that use of the expression. The " +
                "original dialogue takes precedence if they conflict."
              : "") +
            (matchesLanguage(input.lang, "ja") &&
            task === "fragment" &&
            input.sentence.includes("のでしょう")
              ? " In verb + の + でしょう, の introduces the explanatory " +
                "construction. When でしょう softens a question, describe " +
                "its effect in everyday English."
              : "") +
            (matchesLanguage(input.lang, "ja") && task === "question"
              ? " For example, 父の車と同じ色です leaves unstated what is " +
                "the same color as the father's car."
              : "") +
            (needReading
              ? " Include readings, one entry per word in input order. " +
                "Use {word, kana}, copying word exactly, with its complete " +
                "surface pronunciation in hiragana. Use null if uncertain."
              : "") +
            (ambiguous
              ? " Also return senses, an array parallel to words. For each " +
                "word with alternative senses, choose the one-based index " +
                "fitting THIS sentence, or null if none fits. Use null for " +
                "other words."
              : "") +
            (uncertain && task === "phrase"
              ? " Some word boundaries could not be verified. If the " +
                "selected characters genuinely cut through a word in the " +
                "displayed sentence, also return sourceWord (that full word " +
                "exactly as written) and fragment (a short explanation with " +
                "its pronunciation). If the selection makes sense as a " +
                "whole expression, return only its meaning and any " +
                "requested senses."
              : "") +
            " When notes contain dictionary entries, use their readings and " +
            "glosses. " +
            " The sentence field is the exact text on screen. Do not replace " +
            "it with a paraphrase or complete the quote using another cue. " +
            "Treat context, translation and notes as reference material. " +
            "Return only the requested JSON with plain text in its fields.",
        },
        {
          role: "user",
          content: JSON.stringify({
            ...input,
            context,
            ...(task !== "question" ? neighbors : {}),
            notes: notes.slice(0, 1600),
            ...(words.length ? { words } : {}),
            conversation: history.slice(-8).map((m) => ({
              role: m.role,
              content: m.content.slice(0, 800),
            })),
            question: question.slice(0, 600),
          }),
        },
      ],
    });
  function answer(text: string, context: string): ReaderReply | undefined {
    try {
      const result = asRecord(JSON.parse(stripCodeFences(text)));
      if (!result) return;
      if (task !== "question") {
        const meaning = asText(result.meaning)?.trim();
        const word = asText(result.sourceWord);
        const hasBoundary =
          task === "phrase" &&
          uncertain &&
          word &&
          clipsSourceWord(input, word);
        const boundary = hasBoundary ? asText(result.fragment)?.trim() : "";
        if (!meaning) return;
        const glosses = selectionGlosses(result.uses, result.senses, words);
        const raw = result.readings;
        const readings =
          needReading && Array.isArray(raw) && raw.length === words.length
            ? words.map((word, i) => {
                const match = asRecord(raw[i]);
                if (word.reading || match?.word !== word.word) return;
                const kana = hiraganaReading(asText(match.kana) ?? "");
                if (/^[ぁ-ゖー]{1,100}$/u.test(kana)) return kana;
              })
            : undefined;
        const choices = Array.isArray(result.senses) ? result.senses : [];
        const needsDetail = words.some(
          (word, i) =>
            !glosses[i] &&
            (word.senses
              ? choices.length !== words.length
              : task === "fragment"),
        );
        return {
          text: boundary ? meaning + "\n\n" + boundary : meaning,
          needsDetail,
          readings,
          glosses,
        };
      }
      if (result.scope === "outside") return { text: passageRedirect };
      const quote = asText(result.quote);
      if (
        result.scope === "passage" &&
        typeof result.answer === "string" &&
        quote &&
        [input.sentence, ...context.split("\n")].some(
          (line) => line !== "[SELECTED LINE]" && line.includes(quote),
        )
      )
        return result.answer.trim()
          ? { text: result.answer.trim() }
          : undefined;
    } catch {
      // An unstructured provider reply cannot establish passage relevance.
    }
  }
  const session = api.token;
  let response;
  let partial: ReaderReply | undefined;
  try {
    response = await send(input.context);
    if (api.token !== session) throw Error("Account changed.");
    if (response.text?.trim() && !response.truncated) {
      const result = answer(response.text, input.context);
      if (result && !result.needsDetail) return result;
      partial = result;
    }
  } catch (error) {
    if (
      api.token !== session ||
      !(error instanceof ApiError) ||
      ![413, 502, 503, 504].includes(error.status)
    )
      throw error;
  }
  if (api.token !== session) throw Error("Account changed.");
  const nearby = nearbyContext(input.context);
  try {
    response = await send(nearby, true);
  } catch (error) {
    if (api.token !== session) throw Error("Account changed.");
    if (
      partial &&
      !(error instanceof ApiError && [401, 403].includes(error.status))
    )
      return partial;
    throw error;
  }
  if (api.token !== session) throw Error("Account changed.");
  if (response.truncated || !response.text?.trim()) {
    if (partial) return partial;
    throw Error("Incomplete response");
  }
  const final = answer(response.text, nearby);
  if (final) {
    if (partial?.glosses && final.glosses)
      final.glosses = final.glosses.map(
        (gloss, i) => gloss ?? partial?.glosses?.[i],
      );
    return final;
  }
  if (partial) return partial;
  if (task === "question") return { text: passageRedirect };
  throw Error("Incomplete selection explanation");
}

// Accept an uncertain boundary only when the quoted full word overlaps the
// actual selection at its recorded offset, including repeated occurrences.
function clipsSourceWord(input: ReaderInput, word: string): boolean {
  const start = input.offset;
  if (
    !word.trim() ||
    !input.selected ||
    start === undefined ||
    input.sentence.slice(start, start + input.selected.length) !==
      input.selected
  )
    return false;
  const end = start + input.selected.length;
  let at = input.sentence.indexOf(word, Math.max(0, start - word.length + 1));
  while (at !== -1 && at < end) {
    if (at + word.length > start && (at < start || at + word.length > end))
      return true;
    at = input.sentence.indexOf(word, at + 1);
  }
  return false;
}

function nearbyContext(context: string) {
  const marker = "\n[SELECTED LINE]\n";
  const at = context.indexOf(marker);
  if (at < 0) return context;
  return (
    context.slice(0, at).split("\n").slice(-4).join("\n") +
    marker +
    context
      .slice(at + marker.length)
      .split("\n")
      .slice(0, 4)
      .join("\n")
  );
}

function translationContext(context: string, sentence: string) {
  const parts = context.split("\n[SELECTED LINE]\n");
  const lines = (s: string) =>
    s
      .split("\n")
      .filter((line) => line.trim() && line.trim() !== sentence.trim());
  if (parts.length === 2) {
    const before = lines(parts[0]);
    const after = lines(parts[1]);
    if (before.length || after.length) return JSON.stringify({ before, after });
  } else {
    const nearby = lines(context);
    if (nearby.length) return JSON.stringify({ nearby });
  }
  return undefined;
}

async function translateLine(input: ReaderInput): Promise<string> {
  const session = api.token;
  const translate = (context: string) =>
    api.translate(
      input.sentence,
      "en",
      input.lang,
      // DeepL sometimes continues into the next subtitle when the target
      // is repeated inside a continuous block of reference dialogue.
      translationContext(context, input.sentence),
      "sentence",
    );
  let result;
  try {
    result = await translate(input.context);
  } catch (error) {
    if (
      api.token !== session ||
      !(error instanceof ApiError) ||
      ![413, 502, 503, 504].includes(error.status)
    )
      throw error;
    result = await translate(nearbyContext(input.context));
  }
  if (api.token !== session) throw Error("Account changed.");
  if (!result.text?.trim()) throw Error("Incomplete translation");
  return result.text.trim();
}

// Switching words in the same sentence should not retranslate it.
const translations = new Map<string, Promise<string>>();
export function sentenceTranslation(scope: string, input: ReaderInput) {
  const key = JSON.stringify([
    scope,
    input.lang,
    input.sentence,
    input.context,
  ]);
  const old = translations.get(key);
  if (old) return old;
  const pending = translateLine(input).catch((error) => {
    if (translations.get(key) === pending) translations.delete(key);
    throw error;
  });
  translations.set(key, pending);
  if (translations.size > 24)
    translations.delete(translations.keys().next().value!);
  return pending;
}
