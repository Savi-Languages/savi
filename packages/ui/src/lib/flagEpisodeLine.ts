import { accountSubject } from "./accountSubject";
import { api, queue } from "./instances";
import {
  episodeStudyFault,
  flaggedActions,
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
): Promise<void> {
  const owner = accountSubject(api.token);
  if (episode.source === "daemon") {
    await queue.enqueue("flag", { episodeId: episode.id, lineId });
    return;
  }
  if (analyzed && analyzed.owner !== owner)
    throw Error("Account changed. Reopen the episode.");
  const result = analyzed
    ? undefined
    : await studyEpisode(episode, sidecar).catch((error: unknown) => {
        throw episodeStudyFault(error, "ui.lineFlag");
      });
  if (accountSubject(api.token) !== owner)
    throw Error("Account changed. Reopen the episode.");
  const lemmas =
    analyzed?.lemmas ??
    result?.annotated.lines.find((line) => line.index === lineId)?.flagLemmas;
  if (!lemmas) throw Error("Review words are unavailable. Please try again.");
  if (lemmas.length === 0) throw Error("No words in this line need review.");
  await queue.enqueue("flaggedWords", {
    account: owner,
    actions: flaggedActions(
      episode.lang ?? sidecar.lang,
      episode.id,
      lineId,
      lemmas,
      Date.now(),
    ),
  });
}
