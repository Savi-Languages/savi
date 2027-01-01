import { useState } from "react";
import { api } from "../lib/instances";
import { speak } from "../lib/speech";
import Icon from "./Icon";
import "../coast/subtitles.css";
import { useStudyAccountRevision } from "../lib/studyAccountRevision";
import { guardAccount } from "../lib/accountSubject";
type Props = {
  line: string;
  lang: string;
  focus: string;
  offset?: number;
  speechDisabled?: boolean;
};
export default function SubtitleContext(props: Props) {
  const owner = useStudyAccountRevision();
  const key = JSON.stringify([owner, props.lang, props.line]);
  return <ContextLine key={key} {...props} />;
}
function ContextLine({ line, lang, focus, offset, speechDisabled }: Props) {
  const [guard] = useState(() => guardAccount(api));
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
      guard();
      const response = await api.translate(line, "en", lang, "", "sentence");
      guard();
      if (!response.text?.trim()) throw Error();
      setEnglish(response.text);
      show(true);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  const index =
    focus && (offset === undefined || line.startsWith(focus, offset))
      ? (offset ?? line.indexOf(focus))
      : -1;
  return (
    <div className="decision-context decisions">
      <button
        aria-label="Play sentence"
        disabled={speechDisabled}
        onClick={() => speak(line, lang)}
      >
        <Icon name="volume" size={18} />
      </button>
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
    </div>
  );
}
