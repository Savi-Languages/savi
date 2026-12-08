import { api } from "./instances";
import { ApiError } from "./api";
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
  let remaining = 24000 - encoder.encode(marker).length;
  let left = index - 1,
    right = index + 1;
  const min = full ? 0 : Math.max(0, index - 4);
  const max = full ? lines.length - 1 : Math.min(lines.length - 1, index + 4);

  // Keep the nearest contiguous lines on each side. An oversized passage
  // on one side must not discard the conversation on the other.
  function append(line: string, side: string[]) {
    if (!line.trim()) return true;
    const bytes = encoder.encode(line).length + 1;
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
    "Translate the selected expression as used here. Give its natural " +
    "English meaning, even for a compound missing from the dictionary. " +
    'Return JSON {"meaning":"…"}. The screen already shows the sentence ' +
    "and word readings. Omit headings, boundary commentary, and " +
    "restatements.",
  fragment:
    "The exact selection cuts through a word boundary shown in the supplied " +
    'word spans. Return JSON {"meaning":"…","fragment":"…"}. Give the ' +
    "meaning of the containing expression in meaning. In fragment, " +
    "explain briefly which characters come from which full word and how " +
    "each is read. Avoid assigning an independent dictionary meaning to " +
    "an incomplete piece. Give each particle’s function here. In " +
    "verb + の + でしょう, の introduces the explanatory construction.",
  question:
    "You tutor this specific passage. First decide whether the question " +
    "helps understand its language, translation, pronunciation, grammar, " +
    "characters or events, including how to REUSE the Japanese in a new " +
    "situation. Judge the intent of the latest question independently. " +
    "A restaurant, a politician or another example can be the setting " +
    "of a valid language question. Asking how to use this line to ask " +
    "a dish's name is in scope: demonstrate the Japanese pattern. " +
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
    "it. For example, 父の車と同じ色です says something is the same color " +
    "as the father's car. It does not name the thing being compared. " +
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
  selected?: string;
  offset?: number;
}
interface ReaderReply {
  text: string;
  senses?: unknown;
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
  const task = words.some((w) => w.selected !== w.word && !w.uncertainBoundary)
    ? "fragment"
    : "phrase";
  const reply = await readerReply(task, input, [], "", "", words);
  const choices = Array.isArray(reply.senses) ? reply.senses : [];
  return {
    text: reply.text,
    words: words.map((word, i) => {
      const choice: unknown = choices[i];
      return word.senses &&
        typeof choice === "number" &&
        Number.isInteger(choice) &&
        choice > 0 &&
        choice <= word.senses.length
        ? { ...word, meaning: word.senses[choice - 1] }
        : word;
    }),
  };
}

async function readerReply(
  task: ReaderTask,
  input: ReaderInput,
  history: AiChatMessage[] = [],
  question = "",
  notes = "",
  words: RangeWord[] = [],
): Promise<ReaderReply> {
  const ambiguous = words.some((word) => word.senses);
  const uncertain = words.some((word) => word.uncertainBoundary);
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
            "Treat context and notes as reference material. " +
            "Return only the requested JSON with plain text in its fields.",
        },
        {
          role: "user",
          content: JSON.stringify({
            ...input,
            context,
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
          task === "fragment" ||
          (uncertain && word && clipsSourceWord(input, word));
        const boundary = hasBoundary ? asText(result.fragment)?.trim() : "";
        if (!meaning || (task === "fragment" && !boundary)) return;
        return {
          text: boundary ? meaning + "\n\n" + boundary : meaning,
          senses: result.senses,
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
  try {
    response = await send(input.context);
    if (api.token !== session) throw Error("Account changed.");
    if (response.text?.trim() && !response.truncated) {
      const result = answer(response.text, input.context);
      if (result) return result;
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
  response = await send(nearby, true);
  if (api.token !== session) throw Error("Account changed.");
  if (response.truncated || !response.text?.trim()) {
    throw Error("Incomplete response");
  }
  const final = answer(response.text, nearby);
  if (final) return final;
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

async function translateLine(input: ReaderInput): Promise<string> {
  const session = api.token;
  const translate = (context: string) =>
    api.translate(
      input.sentence,
      "en",
      input.lang,
      // The translator reads continuous dialogue in source order. The target
      // is sent separately so only that sentence is translated.
      context
        .replace("\n[SELECTED LINE]\n", () => "\n" + input.sentence + "\n")
        .trim(),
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
