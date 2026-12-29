import { useMemo, useState, type ComponentProps } from "react";
import {
  readingReviewItem,
  readingTokens,
  type ReadingToken,
} from "../../lib/readingStudy";
import { loadReadingAudio } from "../../lib/readingAudio";
import type { ReadingRecord, ReadingDocument } from "../../lib/reading";
import type { ReadingRepository } from "../../lib/readingRepository";
import WordStudyDialog from "../WordStudyDialog";

export type BookWordSelection = { index: number; token?: ReadingToken };

export function BookWordStudy({
  document,
  selection: initial,
  evidence,
  record,
  repository,
  ...props
}: Omit<
  ComponentProps<typeof WordStudyDialog>,
  | "item"
  | "onSelect"
  | "tokens"
  | "loadAudio"
  | "passages"
  | "sentence"
  | "cardEpisodeId"
  | "repository"
> & {
  document: ReadingDocument;
  evidence?: ReadingToken[];
  record: ReadingRecord;
  repository: ReadingRepository;
}) {
  const sentence = document.sentences[initial.index];
  const [token, setToken] = useState(initial.token);
  const item = useMemo(
    () => readingReviewItem(document, initial.index, token),
    [document, initial.index, token],
  );
  return (
    <WordStudyDialog
      {...props}
      repository={repository}
      cardEpisodeId={document.source?.episodeId}
      passages={document.sentences}
      sentence={sentence}
      tokens={readingTokens(
        sentence.text,
        sentence.words,
        evidence,
        document.lang,
      )}
      loadAudio={() => loadReadingAudio(repository, record)}
      item={item}
      selection={{ index: initial.index, token }}
      onSelect={setToken}
    />
  );
}
