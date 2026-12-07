import { useId, useState } from "react";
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
  const [turns, setTurns] = useState<AiChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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
        {busy && (
          <div className="reader-message reader-message-user">
            <strong>You</strong>
            <p>{question.trim()}</p>
          </div>
        )}
      </div>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const q = question.trim();
          if (!q || busy) return;
          setBusy(true);
          setError("");
          try {
            const local = pronunciationAnswer(
              q,
              input.selected ?? "",
              reading ?? "",
              turns.length > 0,
            );
            const answer =
              local ?? (await readerAnswer("question", input, turns, q, notes));
            setTurns([
              ...turns,
              { role: "user", content: q },
              { role: "assistant", content: answer },
            ]);
            setQuestion("");
          } catch {
            setError("Couldn’t get an answer. Try again.");
          } finally {
            setBusy(false);
          }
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
          disabled={busy}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button className="reading-primary" disabled={!question.trim() || busy}>
          {busy ? "Asking…" : "Ask"}
        </button>
        {busy && <span role="status">Reading your question…</span>}
        {error && <p role="alert">{error}</p>}
      </form>
    </details>
  );
}
