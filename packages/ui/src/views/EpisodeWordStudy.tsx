import { useEffect, useMemo, useState } from "react";
import type { SubtitleCue } from "../lib/episodeReading";
import { resolvedAudioBlob, resolveAudioUrl } from "../lib/audioSource";
import type { LibraryEpisode } from "../lib/driveLibrary";
import { displayTitle, showOf } from "../lib/episodeDisplay";
import { useReadingPreferences } from "../lib/readingPreferences";
import { ReadingRepository } from "../lib/readingRepository";
import { passageReviewItem, type ReadingToken } from "../lib/readingStudy";
import type { Sidecar, SidecarLine } from "../lib/types";
import WordStudyDialog from "./WordStudyDialog";
import ReadingDialog from "./ReadingDialog";

export default function EpisodeWordStudy({
  episode,
  audioUrl,
  sidecar,
  line,
  token,
  tokens,
  scope,
  loadTrack,
  showEnglishSubtitle,
  playClip,
  onSelect,
  onClose,
  onSaved,
}: {
  episode: LibraryEpisode;
  audioUrl?: string;
  sidecar: Sidecar;
  line: SidecarLine;
  token: ReadingToken;
  tokens: ReadingToken[];
  scope: string;
  loadTrack: () => Promise<SubtitleCue[]>;
  showEnglishSubtitle: boolean;
  playClip: (start: number, end: number) => Promise<void>;
  onSelect: (token: ReadingToken) => void;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const repository = useMemo(
    () => (scope ? new ReadingRepository(scope) : undefined),
    [scope],
  );
  const { preferences, update } = useReadingPreferences(scope);
  const [track, setTrack] = useState<SubtitleCue[]>();
  useEffect(() => {
    let alive = true;
    void loadTrack().then((value) => {
      if (alive) setTrack(value);
    });
    return () => {
      alive = false;
    };
  }, [loadTrack]);
  const normalize = (s: string) => s.trim().replace(/\s+/g, " ");
  const original =
    track?.findIndex(
      (c) =>
        c.index === line.index &&
        c.startMs === line.sourceStartMs &&
        normalize(c.text) === normalize(line.text),
    ) ?? -1;
  const lines = original >= 0 ? track! : sidecar.lines;
  const index = original >= 0 ? original : sidecar.lines.indexOf(line);
  // Review reopens a cue by its original timestamp. The active audio file
  // uses condensed timestamps for replay and Anki export.
  const item = useMemo(
    () =>
      passageReviewItem(
        {
          id: JSON.stringify([
            episode.id,
            line.index,
            token.lemma ?? token.text,
          ]),
          episodeId: episode.id,
          lang: episode.lang ?? sidecar.lang,
          show: showOf(episode) ?? "",
          episodeTitle: displayTitle(episode),
          reason: "Saved while listening",
        },
        {
          text: line.text,
          startMs: line.sourceStartMs,
          endMs: line.sourceStartMs + (line.endMs - line.startMs),
        },
        lines,
        index,
        token,
      ),
    [episode, sidecar, line, lines, index, token],
  );
  if (!track)
    return (
      <ReadingDialog title={token.text} onClose={onClose} sheet>
        <p role="status">Looking up word…</p>
      </ReadingDialog>
    );
  return (
    <WordStudyDialog
      key={`${line.index}:${token.text}:${token.textOffset}`}
      item={item}
      sentence={line}
      selection={{ index, token }}
      tokens={tokens}
      onSelect={onSelect}
      playClip={playClip}
      loadAudio={async () => resolvedAudioBlob(await resolveAudioUrl(episode))}
      audioUrl={audioUrl}
      repository={repository}
      preferences={preferences}
      showEnglishSubtitle={showEnglishSubtitle}
      onPreferences={update}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}
