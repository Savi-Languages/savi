import type { TranslationState } from "../PassageText";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/instances";
import {
  transcriptGroupText,
  type TranscriptGroup,
} from "../../lib/transcriptGrouping";
import { ReadingRepository } from "../../lib/readingRepository";
import { ReadingStudyCache } from "../../lib/readingStudyCache";
import { SubtitleTranslationLoader } from "../../lib/subtitleTranslation";
export function useTranscriptTranslations(
  episodeId: string,
  sourceLang: string,
  studyRepository: ReadingRepository,
) {
  const translationTarget = sourceLang.toLowerCase().startsWith("en")
    ? null
    : "en";
  const [translations, setTranslations] = useState<
    ReadonlyMap<string, TranslationState>
  >(new Map());
  const translationsRef =
    useRef<ReadonlyMap<string, TranslationState>>(translations);
  translationsRef.current = translations;
  const translationRevisionRef = useRef(0);
  const translationCache = useMemo(
    () => new ReadingStudyCache(studyRepository),
    [studyRepository],
  );
  const translationLoader = useMemo(
    () =>
      new SubtitleTranslationLoader(translationCache, (text, target, source) =>
        api.translate(text, target, source),
      ),
    [translationCache],
  );
  useEffect(() => {
    translationRevisionRef.current += 1;
    translationsRef.current = new Map();
    setTranslations(new Map());
  }, [episodeId, sourceLang]);

  const setTranslationState = useCallback(
    (text: string, state: TranslationState) => {
      const next = new Map(translationsRef.current);
      next.set(text, state);
      translationsRef.current = next;
      setTranslations(next);
    },
    [],
  );

  const ensureTranslation = useCallback(
    (rawText: string, retry = false) => {
      const text = rawText.trim();
      if (!text || !translationTarget) return;
      const current = translationsRef.current.get(text);
      if (!retry && current && current.status !== "error") return;
      const revision = translationRevisionRef.current;
      setTranslationState(text, { status: "loading" });
      void translationLoader
        .load(sourceLang, translationTarget, text)
        .then((translated) => {
          if (translationRevisionRef.current === revision) {
            setTranslationState(text, { status: "ready", text: translated });
          }
        })
        .catch(() => {
          if (translationRevisionRef.current === revision) {
            setTranslationState(text, { status: "error" });
          }
        });
    },
    [setTranslationState, sourceLang, translationLoader, translationTarget],
  );
  return { translations, translationTarget, ensureTranslation };
}

export function useVisibleTranslations({
  showTranslations,
  translationTarget,
  activeIndex,
  transcriptGroups,
  ensureTranslation,
  transcriptRef,
  groupElsRef,
}: {
  showTranslations: boolean;
  translationTarget: string | null;
  activeIndex: number;
  transcriptGroups: TranscriptGroup[];
  ensureTranslation: (text: string, retry?: boolean) => void;
  transcriptRef: React.RefObject<HTMLDivElement | null>;
  groupElsRef: React.RefObject<Map<number, HTMLElement>>;
}) {
  useEffect(() => {
    if (!showTranslations || !translationTarget || activeIndex < 0) return;
    const activeGroup = transcriptGroups.find((group) =>
      group.positions.includes(activeIndex),
    );
    if (activeGroup) ensureTranslation(transcriptGroupText(activeGroup.lines));
  }, [
    activeIndex,
    ensureTranslation,
    showTranslations,
    transcriptGroups,
    translationTarget,
  ]);

  useEffect(() => {
    if (
      !showTranslations ||
      !translationTarget ||
      transcriptGroups.length === 0
    )
      return;
    if (typeof IntersectionObserver === "undefined") {
      for (const group of transcriptGroups.slice(0, 6)) {
        ensureTranslation(transcriptGroupText(group.lines));
      }
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const firstPosition = Number(
            (entry.target as HTMLElement).dataset.groupPosition,
          );
          const group = transcriptGroups.find(
            (candidate) => candidate.positions[0] === firstPosition,
          );
          if (group) ensureTranslation(transcriptGroupText(group.lines));
        }
      },
      {
        root: transcriptRef.current,
        rootMargin: "240px 0px",
        threshold: 0.01,
      },
    );
    for (const element of groupElsRef.current.values())
      observer.observe(element);
    return () => observer.disconnect();
  }, [
    ensureTranslation,
    showTranslations,
    transcriptGroups,
    translationTarget,
  ]);
}
