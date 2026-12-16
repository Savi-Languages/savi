import { useEffect, useRef, useState } from "react";
import { guardAccount } from "../lib/accountSubject";
import { api } from "../lib/instances";
import { resolveSidecar } from "../lib/audioSource";
import {
  discoveryRecordings,
  type DiscoveryPage,
} from "../lib/discoveryRecordings";
import { listeningReviewItem, saveReadingTarget } from "../lib/readingStudy";
import { studyVocabulary } from "../lib/vocabularySetup";
import { placementKey, readPlacement } from "../lib/placement";
import { evidenceReader } from "../lib/localEvidence";
import { readCalibration } from "../lib/calibration";
import type { WatchReviewItem } from "../lib/watchReview";
import LoadingLabel from "./LoadingLabel";

const button = "min-h-11 rounded-xl px-3 text-sm text-accent bg-accent-dim";
export default function EpisodeSuggestions({ onSaved }: { onSaved(): void }) {
  const [page, setPage] = useState<DiscoveryPage>();
  const [choice, setChoice] = useState("");
  const [items, setItems] = useState<WatchReviewItem[]>([]);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const generation = useRef(0);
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
    } catch {
      if (version === generation.current)
        setNote(
          "Couldn’t finish. Check the recording and connection, then retry.",
        );
    } finally {
      if (version === generation.current) setBusy("");
    }
  }
  function load(mode: "open" | "more" | "retry") {
    void run("Finding recordings", async (check) => {
      const cursor =
        mode === "open"
          ? undefined
          : mode === "more"
            ? page?.next
            : page?.retry;
      const batch = await discoveryRecordings(12, cursor);
      check();
      const byId = new Map((page?.choices ?? []).map((c) => [c.key, c]));
      for (const c of batch.choices) byId.set(c.key, c);
      const next = { ...(mode === "retry" ? page?.next : {}), ...batch.next };
      setPage({
        ...batch,
        choices: [...byId.values()],
        next: Object.keys(next).length ? next : undefined,
      });
    });
  }
  function suggest() {
    const recording = page?.choices.find((c) => c.key === choice);
    if (!recording) return;
    setItems([]);
    void run("Checking recorded lines", async (check) => {
      const episode = await recording.open();
      check();
      const [record, known, study, settings] = await Promise.all([
        resolveSidecar(episode),
        studyVocabulary(AbortSignal.timeout(30000)),
        import("../lib/episodeSuggestions"),
        api.getSettings("episodeSuggestions").catch(() => undefined),
      ]);
      check();
      const terms = await study.loadStudyTerms();
      check();
      const result = study.episodeSuggestions(record.lines, known, terms, {
        read: evidenceReader(),
        stats: readCalibration(),
        placement: readPlacement(settings?.settings?.[placementKey]?.value),
        now: Date.now(),
      });
      setItems(
        result.map(({ word, index }) =>
          listeningReviewItem(
            episode,
            "ja",
            record.lines[index],
            record.lines,
            index,
            { text: word, lemma: word },
          ),
        ),
      );
      if (!result.length) setNote("No new candidates in these recorded lines.");
    });
  }
  function decide(item: WatchReviewItem, known: boolean) {
    void run("Saving", async (check) => {
      if (known) {
        if (!(await api.markKnown({ lang: "ja", lemma: item.focus })).ok)
          throw Error("Not saved");
      } else await saveReadingTarget(item, false);
      check();
      setItems((old) => old.filter((i) => i !== item));
      setNote(
        item.focus + (known ? " marked known." : " saved for episode review."),
      );
      if (!known) onSaved();
    });
  }
  return (
    <details
      className="rounded-2xl border border-border bg-surface px-4"
      onToggle={(e) => {
        if (e.currentTarget.open && !busy && !page) load("open");
      }}
    >
      <summary className="cursor-pointer py-4 font-medium">
        Find words in a recording
      </summary>
      <fieldset className="min-w-0 space-y-3 pb-4 text-sm" disabled={!!busy}>
        <p className="text-muted">
          Preview up to 10 suggestions from one episode. Savi skips exact
          matches in your known and learning lists.
        </p>
        {!!page?.choices.length && (
          <select
            aria-label="Recording for word suggestions"
            className="min-h-12 w-full rounded-xl bg-surface-2 p-2 text-base"
            value={choice}
            onChange={(e) => {
              setChoice(e.target.value);
              setItems([]);
              setNote("");
            }}
          >
            <option value="">Choose a recording</option>
            {page.choices.map((c) => (
              <option key={c.key} value={c.key}>
                {c.show && !c.title.startsWith(c.show) ? c.show + " · " : ""}
                {c.title}
              </option>
            ))}
          </select>
        )}
        <div className="flex flex-wrap gap-2">
          {choice && (
            <button className={button} onClick={suggest}>
              Suggest words
            </button>
          )}
          {page?.next && (
            <button className={button} onClick={() => load("more")}>
              More recordings
            </button>
          )}
          {(page?.retry || (!page && !busy)) && (
            <button className={button} onClick={() => load("retry")}>
              Retry recordings
            </button>
          )}
        </div>
        {page?.warning && <p>{page.warning}</p>}
        {page && !page.choices.length && !page.warning && !page.next && (
          <p>No Japanese recordings available yet.</p>
        )}
        <div role="status">
          {busy ? <LoadingLabel>{busy}</LoadingLabel> : note}
        </div>
        {items.map((item) => (
          <div key={item.id} className="space-y-2 border-t border-border pt-3">
            <p lang="ja" className="text-lg font-medium">
              {item.focus}
            </p>
            <p lang="ja" className="break-words text-base">
              {item.lineText}
            </p>
            <div className="flex flex-wrap gap-2">
              <button className={button} onClick={() => decide(item, false)}>
                Save for review
              </button>
              <button
                className="min-h-11 px-2"
                onClick={() => decide(item, true)}
              >
                I know this
              </button>
            </div>
          </div>
        ))}
        {!!items.length && (
          <p className="text-xs text-muted">
            Word frequency from Serge Sharoff’s Leeds Internet Japanese Corpus,
            adapted under{" "}
            <a href="https://creativecommons.org/licenses/by/2.5/">CC BY 2.5</a>
            . Written forms adapted from{" "}
            <a href="https://www.edrdg.org/edrdg/licence.html">
              JMdict © J. Breen and EDRDG
            </a>{" "}
            under CC BY-SA 4.0.
          </p>
        )}
      </fieldset>
    </details>
  );
}
