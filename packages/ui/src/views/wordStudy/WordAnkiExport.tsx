import { useState } from "react";
import { hasAnkiFileExport } from "../../lib/ankiFileExport";
import { daemonApi } from "../../lib/instances";
import { exportReadingAnki } from "../../lib/readingAnkiExport";
import { readingCardAudio } from "../../lib/readingCardAudio";
import { readingClip } from "../../lib/readingLocalTools";
import type { DictResponse } from "../../lib/types";
import PreferenceSwitch from "../PreferenceSwitch";
import { ReaderSelect } from "../ReaderControls";
import { isReadingAccount, type StudyProps } from "./model";

export function WordAnkiExport({
  study,
  dictionary,
  reading,
  exportCard,
  exporting,
}: {
  study: Pick<
    StudyProps,
    | "item"
    | "cardEpisodeId"
    | "sentence"
    | "selection"
    | "preferences"
    | "repository"
    | "playClip"
    | "loadAudio"
    | "onPreferences"
  >;
  dictionary: DictResponse | null;
  reading: string | undefined;
  exportCard: (task: () => Promise<string>) => void;
  exporting: boolean;
}) {
  const {
    item,
    cardEpisodeId,
    sentence,
    selection,
    preferences,
    repository,
    playClip,
    loadAudio,
    onPreferences,
  } = study;
  const { token } = selection;
  const [wantsAudio, setWantsAudio] = useState(true);
  const cardAudio = readingCardAudio(sentence, token, preferences.cardType);
  const availableAudio = playClip && loadAudio ? cardAudio : undefined;

  if (!repository || !token || !preferences.showAnkiExport) return null;
  const cardItem = cardEpisodeId ? { ...item, episodeId: cardEpisodeId } : item;
  return (
    <details className="reading-study-disclosure reading-export-bottom">
      <summary>Export to Anki</summary>
      <div className="reading-anki-fields">
        <ReaderSelect
          label="Card front"
          value={preferences.cardType}
          options={[
            ["sentence", "Sentence"],
            ["word", "Word"],
          ]}
          onChange={(cardType) => onPreferences?.({ cardType })}
        />
        <label>
          Anki deck
          <input
            value={preferences.ankiDeck}
            maxLength={200}
            onChange={(event) =>
              onPreferences?.({ ankiDeck: event.target.value })
            }
          />
        </label>
      </div>
      <PreferenceSwitch
        className="reading-inline-label"
        checked={!!availableAudio && wantsAudio}
        onChange={setWantsAudio}
        role="checkbox"
        inputFirst
        disabled={!availableAudio}
      >
        <span>Original {cardAudio?.kind ?? "sentence"} audio on the back</span>
      </PreferenceSwitch>
      {preferences.cardType === "word" && cardAudio?.kind === "sentence" && (
        <p>
          Word timing is unavailable. The audio option uses the original
          sentence.
        </p>
      )}
      <button
        disabled={exporting || (!daemonApi.hasBaseUrl && !hasAnkiFileExport())}
        onClick={() =>
          exportCard(async () => {
            let audioBase64: string | undefined;
            if (wantsAudio && availableAudio) {
              const blob = await loadAudio?.();
              if (!blob)
                throw Error(
                  "Choose this audiobook on the current device first.",
                );
              if (!isReadingAccount(repository.scope))
                throw Error("Account changed. Reopen this word.");
              audioBase64 = await readingClip(
                blob,
                availableAudio.startMs,
                availableAudio.endMs,
              );
            }
            return exportReadingAnki({
              repository,
              item: cardItem,
              deck: preferences.ankiDeck,
              cardType: preferences.cardType,
              audioBase64,
              reading,
              dictionary,
              sourceTitle: item.episodeTitle || "Reading",
            });
          })
        }
      >
        {hasAnkiFileExport() ? "Create Anki deck file" : "Export card to Anki"}
      </button>
      {hasAnkiFileExport() && (
        <p>Open the deck file in Anki to import the card.</p>
      )}
      {!daemonApi.hasBaseUrl && !hasAnkiFileExport() && (
        <p>Open Soak on your computer to export to AnkiConnect.</p>
      )}
    </details>
  );
}
