import { listeningReviewItem, saveReadingTarget } from "./readingStudy";
import { accountSubject } from "./accountSubject";
import { matchesTrackLanguage, transcriptLanguage } from "./languageTag";
import { api, queue } from "./instances";
import {
  episodeStudyFault,
  flaggedActions,
  hasTranscriptFallback,
  studyEpisode,
} from "./episodeStudy";
import type { LibraryEpisode } from "./driveLibrary";
import type { Sidecar } from "./types";

/**
 * Use the daemon's fan-out for local cues and analyzed lemmas for synced cues.
 */
export async function flagEpisodeLine(
  episode: LibraryEpisode,
  sidecar: Sidecar,
  lineId: number,
  analyzed?: { owner: string; lemmas: readonly string[] },
  analysisUnavailable = false,
): Promise<"bookmark" | "words"> {
  const owner = accountSubject(api.token);
  if (episode.source === "daemon") {
    await queue.enqueue("flag", { episodeId: episode.id, lineId });
    return "words";
  }
  if (analyzed && analyzed.owner !== owner)
    throw Error("Account changed. Reopen the episode.");
  const result =
    analyzed || analysisUnavailable
      ? undefined
      : await studyEpisode(episode, sidecar).catch((error: unknown) => {
          if (!hasTranscriptFallback(error))
            throw episodeStudyFault(error, "ui.lineFlag");
          return undefined;
        });
  if (accountSubject(api.token) !== owner)
    throw Error("Account changed. Reopen the episode.");
  const lang = transcriptLanguage(sidecar.lang, episode.lang);
  const labels = result?.annotated;
  const lemmas =
    analyzed?.lemmas ??
    (labels && matchesTrackLanguage(labels.lang, lang)
      ? labels.lines.find((line) => line.index === lineId)?.flagLemmas
      : undefined);
  if (!lemmas?.length) {
    const index = sidecar.lines.findIndex((line) => line.index === lineId);
    const line = sidecar.lines[index];
    if (!line?.text.trim()) throw Error("This subtitle has no text to save.");
    await saveReadingTarget(
      listeningReviewItem(episode, sidecar.lang, line, sidecar.lines, index),
      false,
    );
    return "bookmark";
  }
  await queue.enqueue("flaggedWords", {
    account: owner,
    actions: flaggedActions(
      lang ?? "und",
      episode.id,
      lineId,
      lemmas,
      Date.now(),
    ),
  });
  return "words";
}
