import type { LibraryEpisode } from "./driveLibrary";
import type { ReadingDocument, ReadingSentence } from "./reading";
import {
  readingReviewItem,
  readingTokens,
  type ReadingToken,
} from "./readingStudy";
import { transcriptJoiner, type TranscriptGroup } from "./transcriptGrouping";
import type { AnnotatedToken, SidecarLine } from "./types";

export interface EpisodeStudyGroup {
  sentence: ReadingSentence;
  cues: { line: SidecarLine; offset: number }[];
}

/**
 * Adapt the visible subtitle thought for the shared dialog without creating a
 * book.
 */
export function episodeWordStudy(
  episode: LibraryEpisode,
  lang: string,
  lines: SidecarLine[],
  group: TranscriptGroup,
  annotations: ReadonlyMap<number, AnnotatedToken[]>,
  lineIndex: number,
  tokenIndex: number,
) {
  const tokens: ReadingToken[] = [];
  const cues: EpisodeStudyGroup["cues"] = [];
  let text = "";
  let selected: ReadingToken | undefined;
  for (const line of group.lines) {
    const joiner = text ? transcriptJoiner(text, line.text) : "";
    if (joiner) tokens.push({ text: joiner });
    text += joiner;
    cues.push({ line, offset: text.length });
    const annotated = annotations.get(line.index);
    if (
      line.index === lineIndex &&
      annotated?.map((t) => t.text).join("") !== line.text
    )
      throw Error("This subtitle changed. Tap the word again.");
    // Preserve punctuation and exact offsets even when another cue has not been
    // analyzed yet.
    const parts =
      annotated?.map((t) => t.text).join("") === line.text
        ? annotated
        : readingTokens(line.text, undefined, undefined, lang);
    let offset = text.length;
    parts!.forEach((part, i) => {
      const token = {
        text: part.text,
        lemma: part.lemma,
        reading: part.reading,
        textOffset: offset,
      };
      tokens.push(token);
      if (line.index === lineIndex && i === tokenIndex) selected = token;
      offset += part.text.length;
    });
    text += line.text;
  }
  if (!selected) throw Error("This subtitle changed. Tap the word again.");
  const first = lines.findIndex((line) => line.index === group.lines[0].index);
  const previous = lines.slice(Math.max(0, first - 3), Math.max(0, first));
  const sentence = { text, startMs: group.startMs, endMs: group.endMs };
  const doc: ReadingDocument = {
    id: episode.id,
    title: episode.title,
    author: episode.show ?? "Re-listen",
    lang,
    sentences: [...previous, sentence],
  };
  return {
    doc,
    index: previous.length,
    token: selected,
    tokens,
    studyGroup: { sentence, cues },
  };
}

export function episodeWordReviewItem(
  episode: LibraryEpisode,
  doc: ReadingDocument,
  index: number,
  token?: ReadingToken,
) {
  const item = readingReviewItem(doc, index, token);
  return {
    ...item,
    id:
      `relisten-${episode.id}-${item.lineStartMs}-` +
      `${token?.lemma ?? token?.text ?? ""}`,
    episodeId: episode.id,
    reason: "Saved while listening",
  };
}
