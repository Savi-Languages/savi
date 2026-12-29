import { useEffect, useMemo, useState } from "react";
import type { ReadingDocument } from "../../lib/reading";
import {
  readingEvidenceForDocument,
  type ReadingEvidence,
} from "../../lib/readingStudy";
import { READER_PAGE_SIZE as PAGE_SIZE } from "./useReaderViewport";

export function useReaderEvidence(
  doc: ReadingDocument,
  page: number,
  hasCloudCopy: boolean,
) {
  const [evidence, setEvidence] = useState<ReadingEvidence | null>(null),
    [evidenceError, setEvidenceError] = useState(""),
    [evidenceRevision, setEvidenceRevision] = useState(0);
  useEffect(() => {
    let alive = true;
    setEvidenceError("");
    if (!hasCloudCopy && !doc.source) return;
    readingEvidenceForDocument(doc, page * PAGE_SIZE, PAGE_SIZE)
      .then((r) => {
        if (alive)
          setEvidence((previous) => ({
            ...r,
            sentences: [
              ...(previous?.sentences ?? []).filter(
                (s) => !r.sentences.some((next) => next.index === s.index),
              ),
              ...r.sentences,
            ],
          }));
      })
      .catch(() => {
        if (alive)
          setEvidenceError("Word details are temporarily unavailable.");
      });
    return () => {
      alive = false;
    };
  }, [doc.id, page, hasCloudCopy, evidenceRevision]);
  const evidenceByIndex = useMemo(
    () => new Map(evidence?.sentences.map((s) => [s.index, s.tokens])),
    [evidence],
  );
  const knownPercent = useMemo(() => {
    let total = 0;
    let known = 0;
    for (const sentence of evidence?.sentences ?? []) {
      for (const token of sentence.tokens) {
        if (!token.reportable) continue;
        total++;
        if (token.status === "known") known++;
      }
    }
    return total ? Math.round((known / total) * 100) : null;
  }, [evidence]);

  function markKnown(word: string) {
    setEvidence(
      (current) =>
        current && {
          ...current,
          sentences: current.sentences.map((passage) => ({
            ...passage,
            tokens: passage.tokens.map((token) =>
              token.lemma === word && token.reportable
                ? { ...token, status: "known" }
                : token,
            ),
          })),
        },
    );
  }
  function retry() {
    setEvidenceRevision((revision) => revision + 1);
  }
  return {
    evidence,
    evidenceByIndex,
    evidenceError,
    knownPercent,
    markKnown,
    retry,
  };
}
