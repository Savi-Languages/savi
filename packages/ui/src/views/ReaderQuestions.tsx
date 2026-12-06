import { useState } from "react";
import ReaderAnswerText from "./ReaderAnswerText";
import { readerAnswer, type ReaderInput } from "../lib/readerAssistant";
import type { AiChatMessage } from "../lib/types";

export default function ReaderQuestions({
  input,
  notes,
}: {
  input: ReaderInput;
  notes: string;
}) {
  const [turns, setTurns] = useState<AiChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <details className="reader-disclosure">
      <summary>Ask a follow-up</summary>
      <div aria-live="polite">
        {turns.map((turn, i) => (
          <p className="reader-answer" key={i}>
            <strong>{turn.role === "user" ? "You" : "SAVI"}</strong>
            {" · "}
            {turn.role === "assistant" ? (
              <ReaderAnswerText text={turn.content} />
            ) : (
              turn.content
            )}
          </p>
        ))}
      </div>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const q = question.trim();
          if (!q || busy) return;
          setBusy(true);
          setError("");
          try {
            const answer = await readerAnswer(
              "question",
              input,
              turns,
              q,
              notes,
            );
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
        <label>
          Question about this sentence
          <textarea
            maxLength={600}
            rows={2}
            value={question}
            disabled={busy}
            onChange={(e) => setQuestion(e.target.value)}
          />
        </label>
        <button className="reading-primary" disabled={!question.trim() || busy}>
          {busy ? "Asking…" : "Ask"}
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
    </details>
  );
}
