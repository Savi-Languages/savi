import { useEffect, useSyncExternalStore } from "react";
import {
  offlineReadingDictionary as dictionary,
  readingDictionaryInfo,
} from "../lib/offlineReadingDictionary";

export default function ReadingOfflineDictionary() {
  const status = useSyncExternalStore(dictionary.subscribe, dictionary.status);
  useEffect(() => {
    if (dictionary.status().state === "idle") void dictionary.available();
  }, []);
  return (
    <section
      className="reading-settings-section"
      aria-label="Offline Japanese dictionary"
    >
      <h3>Offline Japanese dictionary</h3>
      <p>
        Look up words and longer expressions without a connection, including
        words you haven’t opened before.
      </p>
      <p className="reading-small">
        {readingDictionaryInfo.entries.toLocaleString()} entries ·{" "}
        {(readingDictionaryInfo.bytes / 1_000_000).toFixed(1)} MB · English
        definitions
      </p>
      {status.state === "ready" ? (
        <>
          <p role="status">Japanese dictionary available offline</p>
          <button onClick={() => void dictionary.remove()}>
            Remove offline dictionary
          </button>
          <small>
            Your books, saved definitions and translations will stay on this
            device.
          </small>
        </>
      ) : status.state === "downloading" ? (
        <>
          <p role="status">
            {status.progress >= 90
              ? "Verifying and saving dictionary…"
              : `Downloading dictionary… ${status.progress}%`}
          </p>
          <progress
            aria-label="Dictionary download"
            value={status.progress}
            max={100}
          />
          <button onClick={dictionary.cancel}>
            Cancel dictionary download
          </button>
        </>
      ) : (
        <>
          {status.state === "checking" && (
            <p role="status">Checking offline dictionary…</p>
          )}
          {status.error && (
            <p role="alert" className="reading-error">
              {status.error}
            </p>
          )}
          <button
            disabled={status.state === "checking"}
            onClick={() => void dictionary.install()}
          >
            {status.state === "error"
              ? "Retry dictionary download"
              : "Download Japanese dictionary"}
          </button>
        </>
      )}
      <small>
        JMdict © James William Breen and EDRDG.{" "}
        <a
          href="https://www.edrdg.org/edrdg/licence.html"
          target="_blank"
          rel="noreferrer"
        >
          Source and licence
        </a>{" "}
        ·{" "}
        <a
          href="https://creativecommons.org/licenses/by-sa/4.0/"
          target="_blank"
          rel="noreferrer"
        >
          CC BY-SA 4.0
        </a>
      </small>
    </section>
  );
}
