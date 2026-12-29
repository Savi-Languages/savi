import { memo } from "react";
import { WordSurface } from "./PassageText";
import ReadingWordButton from "./ReadingWordButton";
import { wordClass } from "../lib/annotation";
import type { ReadingToken } from "../lib/readingStudy";
import type { AnnotatedToken, SidecarLine } from "../lib/types";

// The seek bar updates ten times per second. A caption's words change only
// when its annotation, display preferences or study targets change.
export default memo(function EpisodeTranscriptText({
  line,
  tokens,
  wordColor,
  furigana,
  targetLemmas,
  onWord,
}: {
  line: SidecarLine;
  tokens: AnnotatedToken[];
  wordColor: boolean;
  furigana: boolean;
  targetLemmas: ReadonlySet<string>;
  onWord(
    line: SidecarLine,
    tokens: AnnotatedToken[],
    token: ReadingToken,
  ): void;
}) {
  let offset = 0;
  return tokens.map((t, i) => {
    const textOffset = offset;
    offset += t.text.length;
    const cls = wordColor ? wordClass(t) : undefined;
    const surface = t.parts?.length
      ? t.parts.map((part, index) => (
          <span
            key={index}
            className={
              part.lemma && targetLemmas.has(part.lemma)
                ? "tok target"
                : undefined
            }
          >
            {part.text}
          </span>
        ))
      : t.text;
    const body = (
      <WordSurface reading={furigana ? (t.reading ?? undefined) : undefined}>
        {surface}
      </WordSurface>
    );
    if (t.lemma) {
      return (
        <ReadingWordButton
          key={i}
          type="button"
          className={[
            "tok",
            cls,
            targetLemmas.has(t.lemma) ? "target" : undefined,
          ]
            .filter(Boolean)
            .join(" ")}
          onClick={() => onWord(line, tokens, { ...t, textOffset })}
        >
          {body}
        </ReadingWordButton>
      );
    }
    return (
      <span key={i} className={cls}>
        {body}
      </span>
    );
  });
});
