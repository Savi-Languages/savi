import { useState, type ReactNode } from "react";
import { api } from "../lib/instances";
import { speak } from "../lib/speech";
import Icon from "./Icon";
import "../coast/subtitles.css";
export default function SubtitleContext({
  line,
  lang,
  focus,
  audio,
  translation,
}: {
  line: string;
  lang: string;
  focus: string;
  audio?: ReactNode;
  translation?: ReactNode;
}) {
  const [english, setEnglish] = useState("");
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  const [visible, show] = useState(false);
  async function translate() {
    if (english) {
      show(!visible);
      return;
    }
    wait(true);
    fail(false);
    try {
      const response = await api.translate(line, "en", lang, "", "sentence");
      if (!response.text?.trim()) throw Error();
      setEnglish(response.text);
      show(true);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  const index = focus ? line.indexOf(focus) : -1;
  return (
    <div className="decision-context decisions">
      {audio ?? (
        <button aria-label="Play sentence" onClick={() => speak(line, lang)}>
          <Icon name="volume" size={18} />
        </button>
      )}
      <p lang={lang}>
        {index < 0 ? (
          line
        ) : (
          <>
            {line.slice(0, index)}
            <mark>{focus}</mark>
            {line.slice(index + focus.length)}
          </>
        )}
      </p>
      {translation ?? (
        <>
          {visible && <p>{english}</p>}
          <button disabled={busy} onClick={() => void translate()}>
            {busy
              ? "Translating…"
              : error
                ? "Retry translation"
                : visible
                  ? "Hide translation"
                  : "Show translation"}
          </button>
        </>
      )}
    </div>
  );
}
