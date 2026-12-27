import LoadingLabel from "./LoadingLabel";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReadingRepository } from "../lib/readingRepository";
import {
  ReadingAnkiQueue,
  subscribeReadingExports,
  type PendingCard,
} from "../lib/readingLocalTools";
import { daemonApi } from "../lib/instances";

export default function ReadingExportQueue({
  repository,
  onOpen,
}: {
  repository: ReadingRepository;
  onOpen?: () => void;
}) {
  const queue = useMemo(() => new ReadingAnkiQueue(repository), [repository]);
  const [cards, setCards] = useState<PendingCard[]>([]);
  const [removed, setRemoved] = useState<PendingCard>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const revision = useRef(0),
    alive = useRef(false);
  const refresh = useCallback(async () => {
    const request = ++revision.current;
    try {
      const next = await queue.list();
      if (alive.current && request === revision.current) {
        setCards(next);
        setLoaded(true);
        setLoadError("");
      }
    } catch (e) {
      if (alive.current && request === revision.current) {
        setCards([]);
        setLoaded(true);
        setLoadError(e instanceof Error ? e.message : String(e));
      }
    }
  }, [queue]);
  useEffect(() => {
    alive.current = true;
    refresh();
    const unsubscribe = subscribeReadingExports(refresh);
    window.addEventListener("focus", refresh);
    return () => {
      alive.current = false;
      ++revision.current;
      unsubscribe();
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const pending = cards.filter((card) => !card.noteId),
    completed = cards.filter((card) => card.noteId);
  if (onOpen)
    return pending.length ? (
      <button className="reading-queue-notice" onClick={onOpen}>
        {pending.length} Anki {pending.length === 1 ? "export" : "exports"}{" "}
        waiting · View queue
      </button>
    ) : null;
  return (
    <section className="reading-export-queue" aria-label="Anki export queue">
      <p role="status">
        {loaded ? (
          `${pending.length} pending · ${completed.length} exported`
        ) : (
          <LoadingLabel>Loading exports…</LoadingLabel>
        )}
      </p>
      {!daemonApi.hasBaseUrl && (
        <p className="reading-small">
          Connect the desktop app to send these cards through AnkiConnect.
        </p>
      )}
      <button
        disabled={busy || !pending.length || !daemonApi.hasBaseUrl}
        onClick={() => void run(() => queue.retryAll())}
      >
        {busy ? <LoadingLabel>Working…</LoadingLabel> : "Retry pending exports"}
      </button>
      {(error || loadError) && (
        <p role="alert" className="reading-error">
          {error || loadError}
        </p>
      )}
      {removed && (
        <p className="reading-small" role="status">
          Removed {removed.term} from this queue.{" "}
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await queue.restore(removed);
                setRemoved(undefined);
              })
            }
          >
            Undo removal
          </button>
        </p>
      )}
      {loaded && !loadError && !pending.length && (
        <p className="reading-small">No cards waiting to export.</p>
      )}
      {pending.map((card) => (
        <article
          key={card.key}
          className="reading-export-card"
          aria-label={`Pending export: ${card.term}`}
        >
          <strong lang="ja">{card.term}</strong>
          <p className="reading-small">
            {card.body.deck} ·{" "}
            {(card.body.cardType === "word" ? "Word card" : "Sentence card") +
              " ·"}{" "}
            {card.body.audioBase64 ? "With original audio" : "Text only"}
          </p>
          <details>
            <summary>Sentence context</summary>
            <p lang="ja">{card.body.lineText}</p>
          </details>
          {card.error && (
            <p className="reading-small reading-error">{card.error}</p>
          )}
          <div className="reading-export-actions">
            <button
              disabled={busy || !daemonApi.hasBaseUrl}
              onClick={() => void run(() => queue.send(card))}
            >
              Retry {card.term}
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setRemoved(await queue.remove(card.key));
                })
              }
            >
              Remove {card.term}
            </button>
          </div>
        </article>
      ))}
      {!!completed.length && (
        <details>
          <summary>Recently exported</summary>
          {completed
            .slice(-10)
            .reverse()
            .map((card) => (
              <p className="reading-small" key={card.key}>
                {card.term} · {card.body.deck} · Exported to Anki
              </p>
            ))}
        </details>
      )}
      <small>
        Removing a queued export does not remove cards already in Anki. Undo is
        available while this queue stays open, until you remove another export.
        If the queue is full, send or remove a pending export first.
      </small>
    </section>
  );
}
