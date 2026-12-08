import LoadingLabel from "./LoadingLabel";
import { useEffect, useId, useRef, useState } from "react";
import ReaderAnswerText from "./ReaderAnswerText";
import { readerAnswer, type ReaderInput } from "../lib/readerAssistant";
import type { AiChatMessage } from "../lib/types";
import { pronunciationAnswer } from "../lib/readerPronunciation";

export default function ReaderQuestions({
  input,
  notes,
  reading,
}: {
  input: ReaderInput;
  notes: string;
  reading?: string;
}) {
  const field = useId();
  const composer = useRef<HTMLFormElement>(null);
  const [turns, setTurns] = useState<AiChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState("");
  const [failed, setFailed] = useState("");
  useEffect(() => {
    const form = composer.current;
    const body = form?.closest<HTMLElement>(".reading-dialog-body");
    if (!form || !body || typeof ResizeObserver === "undefined") return;
    // Android resizes the sheet after focusing the input. The browser may
    // scroll the field into its old position before the keyboard has opened.
    const revealComposer = () => {
      const input = form.querySelector("textarea");
      if (!input || document.activeElement !== input) return;
      const viewport = body.getBoundingClientRect();
      const hidden = form.getBoundingClientRect().bottom - viewport.bottom + 8;
      const above = input.getBoundingClientRect().top - viewport.top - 8;
      if (above < 0) body.scrollTop += above;
      else if (hidden > 0) body.scrollTop += Math.min(hidden, above);
    };
    const observer = new ResizeObserver(revealComposer);
    observer.observe(body);
    // A definition or translation can arrive while the keyboard is already up.
    if (body.firstElementChild) observer.observe(body.firstElementChild);
    window.visualViewport?.addEventListener("resize", revealComposer);
    form.addEventListener("focusin", revealComposer);
    return () => {
      observer.disconnect();
      window.visualViewport?.removeEventListener("resize", revealComposer);
      form.removeEventListener("focusin", revealComposer);
    };
  }, []);
  async function ask(text: string) {
    if (!text || pending) return;
    setPending(text);
    setFailed("");
    try {
      const local = pronunciationAnswer(
        text,
        input.selected ?? "",
        reading ?? "",
        turns.length > 0,
      );
      const answer =
        local ?? (await readerAnswer("question", input, turns, text, notes));
      setTurns([
        ...turns,
        { role: "user", content: text },
        { role: "assistant", content: answer },
      ]);
    } catch {
      setFailed(text);
    } finally {
      setPending("");
    }
  }
  return (
    <details className="reader-disclosure">
      <summary>Ask a follow-up</summary>
      <div className="reader-thread" role="log" aria-label="Passage discussion">
        {turns.map((turn, i) => (
          <div className={"reader-message reader-message-" + turn.role} key={i}>
            <strong>{turn.role === "user" ? "You" : "SAVI"}</strong>
            <p className="reader-answer">
              {turn.role === "assistant" ? (
                <ReaderAnswerText text={turn.content} />
              ) : (
                turn.content
              )}
            </p>
          </div>
        ))}
        {(pending || failed) && (
          <div className="reader-message reader-message-user">
            <strong>You</strong>
            <p>{pending || failed}</p>
          </div>
        )}
        {pending && (
          <span role="status">
            <LoadingLabel>Getting an answer…</LoadingLabel>
          </span>
        )}
        {failed && (
          <div className="reader-question-retry">
            <span role="alert">Couldn’t get an answer.</span>
            <button type="button" onClick={() => void ask(failed)}>
              Retry question
            </button>
          </div>
        )}
      </div>
      <form
        ref={composer}
        onSubmit={(e) => {
          e.preventDefault();
          const q = question.trim();
          if (!q || pending) return;
          setQuestion("");
          void ask(q);
        }}
      >
        <label htmlFor={field}>
          {input.selected
            ? `Ask about ${input.selected}`
            : "Ask about this line"}
        </label>
        <textarea
          id={field}
          placeholder="What does it mean here?"
          maxLength={600}
          rows={2}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button
          className="reading-primary"
          disabled={!question.trim() || !!pending}
        >
          Ask
        </button>
      </form>
    </details>
  );
}
