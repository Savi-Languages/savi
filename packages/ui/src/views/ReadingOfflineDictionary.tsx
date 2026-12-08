import LoadingLabel from "./LoadingLabel";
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
      className="reader-dictionary-download"
      aria-label="Offline Japanese dictionary"
    >
      <p className="reading-small">
        {readingDictionaryInfo.entries.toLocaleString()} entries ·{" "}
        {(readingDictionaryInfo.bytes / 1_000_000).toFixed(1)} MB download ·
        English definitions
      </p>
      {status.state === "ready" || status.state === "removing" ? (
        <>
          <p role="status">
            {status.state === "removing" ? (
              <LoadingLabel>Removing dictionary…</LoadingLabel>
            ) : (
              "Japanese dictionary available offline"
            )}
          </p>
          <button
            disabled={status.state === "removing"}
            onClick={() => void dictionary.remove()}
          >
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
            {status.progress >= 99 ? (
              "Saving dictionary…"
            ) : status.progress > 90 ? (
              "Preparing offline lookups…"
            ) : status.progress === 90 ? (
              "Verifying dictionary…"
            ) : (
              <>
                Installing dictionary…{" "}
                <span aria-hidden="true">{status.progress}%</span>
                <span className="sr-only">
                  {Math.floor(status.progress / 10) * 10}% complete
                </span>
              </>
            )}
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
      ) : status.state === "idle" || status.state === "checking" ? (
        <p role="status">
          <LoadingLabel>Checking offline dictionary…</LoadingLabel>
        </p>
      ) : (
        <>
          {status.state === "cancelled" && (
            <p role="status">Dictionary download cancelled.</p>
          )}
          {status.error && (
            <p role="alert" className="reading-error">
              {status.error}
            </p>
          )}
          <button onClick={() => void dictionary.install()}>
            {status.state === "error" || status.state === "cancelled"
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
