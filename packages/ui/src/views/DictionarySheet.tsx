import { speak, speechAvailable } from "../lib/speech";
import { useEffect, useState, type ReactNode } from "react";
import type { DictResponse } from "../lib/types";
import type { ReadingStudyCache } from "../lib/readingStudyCache";
import DictionaryMeanings from "./DictionaryMeanings";
import OfflineKanjiDetails from "./OfflineKanjiDetails";
import ReadingDialog from "./ReadingDialog";
import ReadingOfflineDictionary from "./ReadingOfflineDictionary";
import Icon from "./Icon";
import "../coast/dictionary.css";

export default function DictionarySheet({
  word,
  data,
  reading,
  audio,
  cache,
  close,
  offline,
  onRemoved,
}: {
  word: string;
  data: DictResponse;
  reading?: string;
  audio: ReactNode;
  cache?: ReadingStudyCache;
  close(): void;
  offline?: boolean;
  onRemoved?(): void;
}) {
  const [panel, open] = useState<"kanji" | "offline">();
  const [saved, setSaved] = useState<boolean>();
  const [busy, wait] = useState(false);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let live = true;
    if (cache)
      void cache.dictionary(data.lang, word).then(
        (value) => {
          if (live) setSaved(!!value);
        },
        () => {
          if (live) fail(true);
        },
      );
    return () => {
      live = false;
    };
  }, [cache, word, data.lang]);
  async function update() {
    if (!cache || busy) return;
    wait(true);
    fail(false);
    try {
      if (saved) {
        await cache.removeDictionary(data.lang, word);
        onRemoved?.();
      } else if (!(await cache.saveDictionary(data.lang, word, data))) {
        fail(true);
        return;
      }
      setSaved(!saved);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <ReadingDialog
      title="Dictionary"
      sheet
      onClose={close}
      footer={
        cache && saved !== undefined ? (
          <button className="dict-save" disabled={busy} onClick={update}>
            {saved ? "Remove saved copy" : "Save offline"}
          </button>
        ) : undefined
      }
    >
      <div className="dict-view">
        <div className="dict-term">
          <strong lang={data.lang}>{word}</strong>
          <span>{reading}</span>
          {audio ||
            (speechAvailable() && (
              <button
                aria-label="Play word"
                onClick={() => speak(reading || word, data.lang)}
              >
                <Icon name="volume" />
              </button>
            ))}
        </div>
        <h3>English definitions</h3>
        <DictionaryMeanings data={data} reading={reading} offline={offline} />
        {data.lang === "ja" && (
          <>
            <button className="dict-row" onClick={() => open("offline")}>
              <Icon name="book" />
              Offline dictionary
              <Icon name="forward" />
            </button>
            {/\p{Script=Han}/u.test(word) && (
              <button className="dict-row" onClick={() => open("kanji")}>
                <Icon name="globe" />
                Kanji breakdown
                <Icon name="forward" />
              </button>
            )}
            <a
              className="dict-row"
              href="https://www.edrdg.org/edrdg/licence.html"
              target="_blank"
              rel="noreferrer"
            >
              <Icon name="library" />
              Data and license
              <Icon name="forward" />
            </a>
          </>
        )}
        {failed && (
          <p role="alert">
            Couldn’t access the saved copy. Check device storage.
          </p>
        )}
      </div>
      {panel && (
        <ReadingDialog
          sheet
          title={
            panel === "kanji" ? "Kanji and readings" : "Offline dictionary"
          }
          onClose={() => open(undefined)}
        >
          {panel === "kanji" ? (
            <OfflineKanjiDetails page term={word} mnemonics />
          ) : (
            <ReadingOfflineDictionary />
          )}
        </ReadingDialog>
      )}
    </ReadingDialog>
  );
}
