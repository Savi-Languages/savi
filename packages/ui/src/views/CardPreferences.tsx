import { useState } from "react";
import {
  cardSections,
  frontAudioEnabled,
  type CardDisplay,
  type CardSection,
} from "../lib/reviewCard";
import Icon from "./Icon";
import PreferenceSwitch from "./PreferenceSwitch";
import ReadingDialog from "./ReadingDialog";
import "../coast/book-details.css";
import "../coast/card-preferences.css";

export function playAfterReveal() {
  try {
    return localStorage.getItem("soak.playAfterReveal") === "on";
  } catch {
    return false;
  }
}

function AudioPreference({
  label,
  hint,
  storageKey,
  initial,
}: {
  label: string;
  hint?: string;
  storageKey: string;
  initial: () => boolean;
}) {
  const [enabled, setEnabled] = useState(initial);
  const [failed, setFailed] = useState(false);
  return (
    <PreferenceSwitch
      role="checkbox"
      label={label}
      checked={enabled}
      onChange={(next) => {
        try {
          localStorage.setItem(storageKey, next ? "on" : "off");
          setEnabled(next);
          setFailed(false);
        } catch {
          setFailed(true);
        }
      }}
    >
      <span>
        {label}
        {hint && <small>{hint}</small>}
        {failed && <small role="alert">Couldn’t save this preference.</small>}
      </span>
    </PreferenceSwitch>
  );
}

export default function CardPreferences({
  value,
  onChange,
  close,
  title = "Card display",
  episode = false,
}: {
  title?: string;
  episode?: boolean;
  value: CardDisplay;
  onChange: (v: CardDisplay) => void;
  close: () => void;
}) {
  function row(key: CardSection) {
    return (
      <PreferenceSwitch
        key={key}
        role="checkbox"
        checked={value[key]}
        onChange={(checked) => onChange({ ...value, [key]: checked })}
      >
        <span>{key === "audio" ? "Original audio" : cardSections[key]}</span>
      </PreferenceSwitch>
    );
  }
  return (
    <ReadingDialog
      title={title}
      onClose={close}
      footer={
        <button className="coast-sheet-done" onClick={close}>
          <Icon name="check" size={18} />
          Done
        </button>
      }
    >
      <div className="reader-study-prefs card-preferences">
        <h3>Question</h3>
        <AudioPreference
          label={episode ? "Play button before the answer" : "Word audio"}
          hint={
            episode
              ? "For listening cards, audio is always available."
              : "Hidden when you recall the word."
          }
          storageKey="savi.frontAudio"
          initial={frontAudioEnabled}
        />
        <h3>Answer</h3>
        {row("reading")}
        {row("kanji")}
        {episode && row("meaning")}
        <AudioPreference
          label="Play the line after reveal"
          storageKey="soak.playAfterReveal"
          initial={playAfterReveal}
        />
        <h3>Card details</h3>
        {(Object.keys(cardSections) as CardSection[])
          .filter(
            (k) =>
              k !== "reading" && k !== "kanji" && (!episode || k !== "meaning"),
          )
          .map(row)}
      </div>
    </ReadingDialog>
  );
}
