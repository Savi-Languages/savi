import { useEffect, useMemo, useState } from "react";
import { matchesCapturedCue, type SubtitleCue } from "../lib/episodeReading";
import type { EpisodeStudyGroup } from "../lib/episodeWordStudy";
import type { LibraryEpisode } from "../lib/driveLibrary";
import type { ReadingPreferences } from "../lib/readingPreferences";
import { ReadingRepository } from "../lib/readingRepository";
import { listeningReviewItem, type ReadingToken } from "../lib/readingStudy";
import type { Sidecar, SidecarLine } from "../lib/types";
import WordStudyDialog from "./WordStudyDialog";

export default function EpisodeWordStudy({
  episode,
  sidecar,
  line,
  initialToken,
  tokens,
  studyGroup,
  scope,
  loadTrack,
  preferences,
  playClip,
  onClose,
  onSaved,
  onPreferences,
  onMarkedKnown,
  loadAudio,
}: {
  episode: LibraryEpisode;
  sidecar: Sidecar;
  line: SidecarLine;
  initialToken: ReadingToken;
  tokens: ReadingToken[];
  studyGroup?: EpisodeStudyGroup;
  scope: string;
  loadTrack: () => Promise<SubtitleCue[]>;
  preferences: ReadingPreferences;
  playClip: (start: number, end: number) => Promise<void>;
  onClose: () => void;
  onSaved: (message: string) => void;
  onPreferences?: (patch: Partial<ReadingPreferences>) => void;
  onMarkedKnown?: (lemma: string) => void;
  loadAudio?: () => Promise<Blob | undefined>;
}) {
  const [token, setToken] = useState(initialToken);
  const repository = useMemo(
    () => (scope ? new ReadingRepository(scope) : undefined),
    [scope],
  );
  const [track, setTrack] = useState<SubtitleCue[]>();
  useEffect(() => {
    let alive = true;
    setTrack(undefined);
    void loadTrack()
      .then((value) => {
        if (alive) setTrack(value);
      })
      .catch(() => {
        if (alive) setTrack([]);
      });
    return () => {
      alive = false;
    };
  }, [loadTrack]);
  const tokenOffset = token.textOffset ?? 0;
  const sourceLine =
    studyGroup?.cues.reduce(
      (active, cue) => (cue.offset <= tokenOffset ? cue.line : active),
      line,
    ) ?? line;
  const original = useMemo(
    () => track?.findIndex((cue) => matchesCapturedCue(sourceLine, cue)) ?? -1,
    [track, sourceLine],
  );
  const lines = original >= 0 ? track! : sidecar.lines;
  const index = original >= 0 ? original : sidecar.lines.indexOf(sourceLine);
  // Review reopens a cue by its original timestamp. The active audio file
  // uses condensed timestamps for replay.
  const item = useMemo(
    () =>
      listeningReviewItem(
        episode,
        sidecar.lang,
        sourceLine,
        lines,
        index,
        token,
      ),
    [episode, sidecar.lang, sourceLine, lines, index, token],
  );
  return (
    <WordStudyDialog
      contextReady={track !== undefined}
      item={item}
      sentence={studyGroup?.sentence ?? line}
      passages={lines}
      selection={{ index, sourceIndex: sourceLine.index, token }}
      tokens={tokens}
      onSelect={setToken}
      playClip={playClip}
      repository={repository}
      preferences={preferences}
      onClose={onClose}
      onSaved={onSaved}
      {...{ onPreferences, onMarkedKnown, loadAudio }}
    />
  );
}
