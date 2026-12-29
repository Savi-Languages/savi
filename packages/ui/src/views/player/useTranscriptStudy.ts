import { matchesLanguage, transcriptLanguage } from "../../lib/languageTag";
import { segmentReadingText } from "../../lib/readingStudy";
import { useMemo, useState } from "react";
import { type LibraryEpisode } from "../../lib/driveLibrary";
import type { AnnotatedToken, Sidecar } from "../../lib/types";
import { useEpisodeStudy } from "../../lib/useEpisodeStudy";
import { useWordToolsPreference } from "../../lib/wordToolsPreference";
export function useTranscriptStudy(
  episode: LibraryEpisode,
  sidecar: Sidecar | null,
  minimized: boolean,
) {
  const episodeLang = transcriptLanguage(sidecar?.lang, episode.lang);
  // Furigana + word-status coloring (Japanese episodes with an analyzer).
  const wordTools = useWordToolsPreference();
  const [studyRevision, setStudyRevision] = useState(0);
  const {
    annotated: received,
    studyError,
    flagLemmas,
  } = useEpisodeStudy(
    episode,
    sidecar,
    wordTools.enabled,
    studyRevision,
    !minimized,
  );
  // An older analysis can reuse the same cue numbers after a transcript
  // edit. Never let it replace the displayed sentence or supply its flags.
  const annotated = useMemo(() => {
    const matched = new Map<number, AnnotatedToken[]>();
    const compact = (text: string) => text.replace(/\s+/gu, "");
    for (const line of sidecar?.lines ?? []) {
      const tokens = received.get(line.index);
      if (!tokens?.length) continue;
      const text = tokens.map((token) => token.text).join("");
      if (compact(text) === compact(line.text)) matched.set(line.index, tokens);
    }
    return matched;
  }, [received, sidecar]);
  const localWords = useMemo(() => {
    const words = new Map<number, AnnotatedToken[]>();
    if (matchesLanguage(episodeLang, "ja") && wordTools.enabled && sidecar) {
      for (const line of sidecar.lines) {
        if (!annotated.get(line.index)?.length)
          words.set(line.index, segmentReadingText(line.text, episodeLang));
      }
    }
    return words;
  }, [annotated, episodeLang, sidecar, wordTools.enabled]);
  const hasReadings = useMemo(() => {
    for (const tokens of annotated.values()) {
      if (tokens.some((token) => token.reading)) return true;
    }
    return false;
  }, [annotated]);
  const retryStudy = () => setStudyRevision((n) => n + 1);
  return {
    wordTools,
    annotated,
    flagLemmas,
    localWords,
    hasReadings,
    studyError,
    retryStudy,
  };
}
