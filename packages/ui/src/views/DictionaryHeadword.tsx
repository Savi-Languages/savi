import { useRef, useState, type ReactNode } from "react";
import { speak, speechAvailable } from "../lib/speech";
import Icon from "./Icon";

export default function DictionaryHeadword({
  term,
  lang,
  reading,
  audio,
  variant,
}: {
  term: string;
  lang: string;
  reading?: string;
  audio: ReactNode;
  variant: "sheet" | "study";
}) {
  const study = variant === "study";
  const voiceRequest = useRef(0);
  const [voiceError, setVoiceError] = useState(false);

  function play() {
    if (!study) {
      speak(reading || term, lang);
      return;
    }
    const request = ++voiceRequest.current;
    let heard = false;
    setVoiceError(false);
    speak(reading || term, lang, {
      onStart: () => {
        heard = true;
      },
      onDone: () => {
        if (!heard && request === voiceRequest.current) setVoiceError(true);
      },
    });
  }

  return (
    <div className={study ? "study-entry" : "dict-term"}>
      <strong lang={lang}>{term}</strong>
      <span lang={lang}>{reading}</span>
      {audio ||
        (speechAvailable() && (
          <button
            type="button"
            aria-label={study ? "Hear pronunciation" : "Play word"}
            onClick={play}
          >
            <Icon name="volume" />
          </button>
        ))}
      {voiceError && (
        <small role="status">No voice available for this word.</small>
      )}
    </div>
  );
}
