import { generatedReason, studyProgress } from "../lib/studyProgress";
import { episodeProgress } from "../lib/episodeProgress";
import { useEffect, useRef, useState } from "react";
import { guardAccount } from "../lib/accountSubject";
import { api } from "../lib/instances";
import { resolveSidecar } from "../lib/audioSource";
import type { LibraryEpisode } from "../lib/driveLibrary";
import ChoiceGroup from "../coast/ChoiceGroup";
import { listeningReviewItem, saveReadingTarget } from "../lib/readingStudy";
import { studyVocabulary } from "../lib/vocabularySetup";
import { placementKey, readPlacement } from "../lib/placement";
import { evidenceReader } from "../lib/localEvidence";
import { readCalibration } from "../lib/calibration";
import type { WatchReviewItem } from "../lib/watchReview";
import LoadingLabel from "./LoadingLabel";

export default function EpisodeSuggestions({
  episode,
  onSaved,
  initialCount,
}: {
  episode: LibraryEpisode;
  onSaved(): void;
  initialCount: number;
}) {
  const [count, setCount] = useState(initialCount);
  const [completed, setCompleted] = useState<WatchReviewItem[]>([]);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const generation = useRef(0);
  const [exhausted, finish] = useState(false);
  const pending = useRef<WatchReviewItem[]>([]);
  const [retry, setRetry] = useState(false);
  const [owner] = useState(() => guardAccount(api));
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  async function run(
    label: string,
    task: (check: () => void) => Promise<void>,
  ) {
    const history = studyProgress();
    const key = JSON.stringify([episode.lang, episode.id]);
    if (history.generating.has(key)) {
      setNote("Cards are already being added for this episode.");
      return;
    }
    history.generating.add(key);
    const version = ++generation.current;
    const check = () => {
      owner();
      if (version !== generation.current) throw Error("Closed");
    };
    setBusy(label);
    setNote("");
    try {
      check();
      await task(check);
    } catch (error) {
      if (version === generation.current) {
        setRetry(true);
        setNote(
          error instanceof Error &&
            /daily .*limit reached|resets at 00:00 UTC/i.test(error.message)
            ? "Daily review limit reached. Your " +
                "place is saved. Continue after 00:00 UTC."
            : "Couldn’t finish. Check the " +
                "recording and connection, then retry.",
        );
      }
    } finally {
      history.generating.delete(key);
      if (version === generation.current) {
        setBusy("");
        onSaved();
      }
    }
  }
  function suggest() {
    if (busy || exhausted) return;
    if (!retry) setCompleted([]);
    setRetry(false);
    void run("Checking recorded lines", async (check) => {
      check();
      if (!pending.current.length) {
        const [record, known, study, settings] = await Promise.all([
          resolveSidecar(episode),
          studyVocabulary(AbortSignal.timeout(30000)),
          import("../lib/episodeSuggestions"),
          api.getSettings("episodeSuggestions").catch(() => undefined),
          studyProgress().refresh(true),
        ]);
        check();
        const terms = await study.loadStudyTerms();
        check();
        const lang = episode.lang ?? record.lang ?? "ja";
        const progress = episodeProgress(
          studyProgress().items(),
          episode.id,
          lang,
          record.lines,
        );
        const result = study.episodeSuggestions(record.lines, known, terms, {
          read: evidenceReader(),
          stats: readCalibration(),
          placement: readPlacement(settings?.settings?.[placementKey]?.value),
          now: Date.now(),
          ...progress,
          passageLimit: count,
        });
        pending.current = result.map(({ word, index }) => ({
          ...listeningReviewItem(
            episode,
            lang,
            record.lines[index],
            record.lines,
            index,
            { text: word, lemma: word },
          ),
          reason: generatedReason,
        }));
        if (!result.length) {
          finish(true);
          setNote("No new words matched your level in this episode.");
        }
      }
      const added = pending.current.length;
      if (added) setBusy("Adding cards");
      while (pending.current.length) {
        const candidate = pending.current[0];
        check();
        const saved = await saveReadingTarget(candidate, true);
        check();
        pending.current.shift();
        setCompleted((old) => [...old, saved]);
      }
      if (added)
        setNote(added === 1 ? "1 card added." : added + " cards added.");
    });
  }

  return (
    <div className="coast-tools coast-generate">
      <h3>Generate new cards</h3>
      <p>Continue through the episode, skipping saved and known words.</p>
      <ChoiceGroup
        kind="filter"
        label="New cards"
        disabled={!!busy || (retry && !!pending.current.length) || exhausted}
        value={String(count)}
        options={[1, 5, 10, 15, 20, 24].map((n) => ({
          value: String(n),
          label: String(n),
        }))}
        onChange={(n) => {
          if (!busy && !pending.current.length) {
            pending.current = [];
            setRetry(false);
            setCount(Number(n));
          }
        }}
      />
      <button
        className="coast-sheet-done"
        disabled={!!busy || exhausted}
        aria-busy={!!busy || undefined}
        onClick={suggest}
      >
        {busy ? (
          <LoadingLabel>
            {busy === "Adding cards"
              ? "Adding cards · " +
                completed.length +
                " of " +
                (pending.current.length + completed.length)
              : "Checking recorded lines…"}
          </LoadingLabel>
        ) : retry ? (
          "Retry remaining cards"
        ) : exhausted ? (
          "No new cards"
        ) : completed.length ? (
          "Generate more cards"
        ) : (
          "Generate cards"
        )}
      </button>
      {note && <p role="status">{note}</p>}
      {!!completed.length && <h4>Added to review</h4>}
      {completed.map((item) => (
        <div className="coast-sheet-row" key={item.id}>
          <strong lang="ja">{item.focus}</strong>
          <small lang="ja">{item.lineText}</small>
        </div>
      ))}
    </div>
  );
}
