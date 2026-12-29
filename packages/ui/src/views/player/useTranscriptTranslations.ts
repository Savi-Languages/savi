import type { TranslationState } from "../PassageText";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Sidecar } from "../../lib/types";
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
  sidecar: Sidecar | null,
  setDefinition: (value: null) => void,
  setStudyNotice: (value: string) => void,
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
  const activeLoader = useRef<SubtitleTranslationLoader | null>(null);
  const translationCache = useMemo(
    () => new ReadingStudyCache(studyRepository),
    [studyRepository],
  );
  const translationLoader = useMemo(() => {
    // The loader saves successful replies before it updates the player.
    // Discard late replies here so a replaced track cannot change the cache.
    const check = () => {
      if (activeLoader.current !== loader) throw Error("Transcript changed.");
    };
    const loader = new SubtitleTranslationLoader(
      translationCache,
      async (text, target, source) => {
        check();
        const result = await api.translate(text, target, source);
        check();
        return result;
      },
    );
    return loader;
  }, [episodeId, sourceLang, translationCache, sidecar]);
  useLayoutEffect(() => {
    activeLoader.current = translationLoader;
    translationsRef.current = new Map();
    setTranslations(new Map());
    setDefinition(null);
    setStudyNotice("");
    return () => {
      activeLoader.current = null;
    };
  }, [translationLoader]);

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
      if (
        !text ||
        !translationTarget ||
        activeLoader.current !== translationLoader
      )
        return;
      const current = translationsRef.current.get(text);
      if (!retry && current && current.status !== "error") return;
      setTranslationState(text, { status: "loading" });
      void translationLoader
        .load(sourceLang, translationTarget, text)
        .then((translated) => {
          if (activeLoader.current === translationLoader) {
            setTranslationState(text, { status: "ready", text: translated });
          }
        })
        .catch(() => {
          if (activeLoader.current === translationLoader) {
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
