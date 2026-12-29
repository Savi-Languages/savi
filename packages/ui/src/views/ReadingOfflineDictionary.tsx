import { TitleAndDescription } from "./TitleAndDescription";
import Icon from "./Icon";
import LoadingLabel from "./LoadingLabel";
import { useEffect, useSyncExternalStore } from "react";
import {
  offlineReadingDictionary as dictionary,
  readingDictionaryInfo,
} from "../lib/offlineReadingDictionary";

export default function ReadingOfflineDictionary({
  compact = false,
}: { compact?: boolean } = {}) {
  const status = useSyncExternalStore(dictionary.subscribe, dictionary.status);
  useEffect(() => {
    if (dictionary.status().state === "idle") void dictionary.available();
  }, []);
  if (compact && status.state === "ready") return null;
  if (
    compact &&
    status.state !== "downloading" &&
    status.state !== "checking" &&
    status.state !== "removing"
  )
    return (
      <div className="coast-offline-shortcut">
        {status.error && <p role="alert">{status.error}</p>}
        <button
          className="coast-sheet-row"
          onClick={() => void dictionary.install()}
        >
          <Icon name="download" />
          <span>
            Download Japanese dictionary
            <small>
              Offline lookups ·{" "}
              {(readingDictionaryInfo.bytes / 1_000_000).toFixed(1)} MB
            </small>
          </span>
        </button>
      </div>
    );
  return (
    <section
      className="reader-dictionary-download"
      aria-label="Offline Japanese dictionary"
    >
      <div className="dict-status">
        <Icon name="book" />
        <TitleAndDescription
          as="div"
          title="Japanese to English"
          description={
            status.state === "ready" ? "Available offline" : "Offline lookups"
          }
        />
      </div>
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
            className="dict-remove"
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
              <LoadingLabel>Saving dictionary…</LoadingLabel>
            ) : status.progress > 80 ? (
              <LoadingLabel>
                Preparing offline lookups… {status.progress}%
              </LoadingLabel>
            ) : status.progress === 80 ? (
              <LoadingLabel>Verifying dictionary…</LoadingLabel>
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
      {!compact && (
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
      )}
    </section>
  );
}
