import type { ReadingDocument } from "./reading";
import { recommendationWords } from "./recommendationSample";

type Example = { word: string; count: number; index: number };

export async function compareTranscript(
  doc: Pick<ReadingDocument, "lang" | "sentences">,
  profile: ReadonlyMap<string, string>,
  signal: AbortSignal,
) {
  const unfamiliar = new Map<string, Example>();
  let total = 0;
  let known = 0;
  let unassessed = 0;
  signal.throwIfAborted();
  let pauseAt = performance.now() + 12;
  for (const [index, line] of doc.sentences.entries()) {
    // Full books can contain many more lines than the shelf preview.
    if (performance.now() >= pauseAt) {
      await new Promise<void>((resume) => setTimeout(resume, 0));
      signal.throwIfAborted();
      pauseAt = performance.now() + 12;
    }
    for (const word of recommendationWords(line, doc.lang)) {
      total++;
      const bucket = profile.get(word);
      if (bucket === "known") known++;
      else if (bucket === "new" || bucket === "word_box") {
        const item = unfamiliar.get(word);
        if (item) item.count++;
        else unfamiliar.set(word, { word, count: 1, index });
      } else unassessed++;
    }
  }
  // Break equal counts by first appearance and keep only three examples.
  const prepare: Example[] = [];
  for (const item of unfamiliar.values()) {
    if (prepare.length === 3 && item.count <= prepare[2].count) continue;
    prepare.push(item);
    prepare.sort((a, b) => b.count - a.count);
    if (prepare.length > 3) prepare.pop();
  }
  const gain = prepare.reduce((n, item) => n + item.count, 0);
  const percentage = (count: number) =>
    total > unassessed ? (100 * count) / total : undefined;
  return {
    total,
    known,
    unassessed,
    unfamiliar: unfamiliar.size,
    prepare,
    coverage: percentage(known),
    projected: percentage(known + gain),
  };
}
