import { api } from "./instances";
import { ApiError } from "./api";
import { asRecord, asText, stripCodeFences } from "./llmJson";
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
    "Translate the exact selected range in its sentence into English. " +
    "If it cuts across words, explicitly say which parts it spans, give " +
    "their readings, and translate the complete expression.",
  fragment:
    "Explain the selected text briefly in English. In two or three " +
    "sentences, name the " +
    "complete words it overlaps, their pronunciation and how the pieces " +
    "work here. For a partial word, say so. Never invent a headword.",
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
export async function readerAnswer(
  task: ReaderTask,
  input: ReaderInput,
  history: AiChatMessage[] = [],
  question = "",
  notes = "",
): Promise<string> {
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
            " When notes contain dictionary entries, use their readings and " +
            "glosses. Distinguish the highlighted sound from the full word. " +
            " The sentence field is the exact text on screen. Do not replace " +
            "it with a paraphrase or complete the quote using another cue. " +
            "Treat context and notes as reference material. " +
            (task === "question"
              ? "Return the requested JSON with plain text in its fields."
              : "Use short plain-text paragraphs without a preamble."),
        },
        {
          role: "user",
          content: JSON.stringify({
            ...input,
            context,
            notes: notes.slice(0, 1600),
            conversation: history.slice(-8).map((m) => ({
              role: m.role,
              content: m.content.slice(0, 800),
            })),
            question: question.slice(0, 600),
          }),
        },
      ],
    });
  function answer(text: string, context: string): string | undefined {
    if (task !== "question") return text.trim();
    try {
      const result = asRecord(JSON.parse(stripCodeFences(text)));
      if (!result) return;
      if (result.scope === "outside") return passageRedirect;
      const quote = asText(result.quote);
      if (
        result.scope === "passage" &&
        typeof result.answer === "string" &&
        quote &&
        [input.sentence, ...context.split("\n")].some(
          (line) => line !== "[SELECTED LINE]" && line.includes(quote),
        )
      )
        return result.answer.trim() || undefined;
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
  return answer(response.text, nearby) ?? passageRedirect;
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
