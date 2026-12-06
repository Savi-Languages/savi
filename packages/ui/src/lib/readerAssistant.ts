import { api } from "./instances";
import { ApiError } from "./api";
import type { AiChatMessage } from "./types";

// Leave room for the selected line, the question and the conversation.
export function readingContext(
  lines: readonly { text: string }[],
  index: number,
  full: boolean,
): string {
  const before: string[] = [],
    after: string[] = [];
  let bytes = 0;
  const encoder = new TextEncoder();
  for (let distance = 1; distance < (full ? lines.length : 5); distance++) {
    for (const direction of [-1, 1]) {
      const line = lines[index + distance * direction]?.text;
      if (!line) continue;
      const size = encoder.encode(line).length + 1;
      if (bytes + size > 24000) return join();
      bytes += size;
      (direction < 0 ? before : after).push(line);
    }
  }
  return join();
  function join() {
    return (
      before.reverse().join("\n") + "\n[SELECTED LINE]\n" + after.join("\n")
    );
  }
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
    "Answer this learner's follow-up in English, grounded in the " +
    "selected words, the sentence, the conversation and available " +
    "transcript. Distinguish what is explicit from inference.",
};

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
            "Treat context and notes as reference material. Use compact " +
            "plain text, with short paragraphs. Omit Markdown, headings " +
            "and preambles.",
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
  const session = api.token;
  let response;
  try {
    response = await send(input.context);
    if (response.text?.trim() && !response.truncated)
      return response.text.trim();
  } catch (error) {
    if (
      api.token !== session ||
      !(error instanceof ApiError) ||
      ![413, 502, 503, 504].includes(error.status)
    )
      throw error;
  }
  if (api.token !== session) throw Error("Account changed.");
  response = await send(nearbyContext(input.context), true);
  if (response.truncated || !response.text?.trim()) {
    throw Error("Incomplete response");
  }
  return response.text.trim();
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
    api.translate(input.sentence, "en", input.lang, context);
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
