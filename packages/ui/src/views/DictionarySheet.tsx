import { useEffect, useState, type ReactNode } from "react";
import type { DictResponse } from "../lib/types";
import type { ReadingStudyCache } from "../lib/readingStudyCache";
import DictionaryCopyButton from "./DictionaryCopyButton";
import DictionaryHeadword from "./DictionaryHeadword";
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
  return (
    <ReadingDialog
      title="Dictionary"
      sheet
      onClose={close}
      footer={
        cache && saved !== undefined ? (
          <DictionaryCopyButton
            cache={cache}
            data={data}
            lang={data.lang}
            term={word}
            saved={saved}
            className="dict-save"
            onSavedChange={(next) => {
              if (!next) onRemoved?.();
              setSaved(next);
            }}
            onError={(error) => fail(!!error)}
          />
        ) : undefined
      }
    >
      <div className="dict-view">
        <DictionaryHeadword
          variant="sheet"
          lang={data.lang}
          term={word}
          reading={reading}
          audio={audio}
        />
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
