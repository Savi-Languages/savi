import ReadingDialog from "./ReadingDialog";
import SubtitleContext from "./SubtitleContext";
import { speak } from "../lib/speech";
import Icon from "./Icon";
import LoadingLabel from "./LoadingLabel";
import { useEffect, useLayoutEffect, useId, useRef, useState } from "react";
import ReaderAnswerText from "./ReaderAnswerText";
import { readerAnswer, type ReaderInput } from "../lib/readerAssistant";
import type { AiChatMessage } from "../lib/types";
import { pronunciationAnswer } from "../lib/readerPronunciation";
import { useStudyAccountRevision } from "../lib/studyAccountRevision";
import { guardAccount } from "../lib/accountSubject";
import { api } from "../lib/instances";

type QuestionProps = {
  episode?: string;
  sentenceOnly?: boolean;
  primary?: boolean;
  input: ReaderInput;
  notes: string;
  reading?: string;
};

export function useQuestionThread() {
  const [guard] = useState(() => guardAccount(api));
  const [turns, setTurns] = useState<AiChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState("");
  const [failed, setFailed] = useState("");
  return {
    guard,
    turns,
    setTurns,
    question,
    setQuestion,
    pending,
    setPending,
    failed,
    setFailed,
  };
}

export default function ReaderQuestions(props: QuestionProps) {
  const owner = useStudyAccountRevision();
  const { lang, sentence, selected, offset, context } = props.input;
  const key = JSON.stringify([
    owner,
    lang,
    sentence,
    selected,
    offset,
    context,
    props.episode,
  ]);
  return <Questions key={key} {...props} />;
}

function Questions(props: QuestionProps) {
  const conversation = useQuestionThread();
  return <QuestionPanel {...props} conversation={conversation} />;
}

export function QuestionPanel({
  episode,
  sentenceOnly,
  primary = false,
  input,
  notes,
  reading,
  conversation,
}: QuestionProps & { conversation: ReturnType<typeof useQuestionThread> }) {
  const [open, setOpen] = useState(false);
  const field = useId();
  const composer = useRef<HTMLFormElement>(null);
  const {
    turns,
    setTurns,
    question,
    setQuestion,
    pending,
    setPending,
    failed,
    setFailed,
  } = conversation;
  const thread = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const field = composer.current?.querySelector("textarea");
    if (!field) return;
    const resize = () => {
      const top = field.scrollTop;
      field.style.height = "auto";
      field.style.height = field.scrollHeight + "px";
      field.scrollTop = top;
    };
    resize();
    if (typeof ResizeObserver === "undefined") return;
    let width = field.clientWidth;
    const observer = new ResizeObserver(() => {
      if (field.clientWidth === width) return;
      width = field.clientWidth;
      resize();
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [question, open]);
  useEffect(() => {
    if (!open) return;
    const log = thread.current;
    const body = log?.closest<HTMLElement>(".reading-dialog-body");
    const latest = log?.lastElementChild;
    if (!body || !latest) return;
    // Start a long reply at its first line. Don't scroll the card behind it.
    const frame = requestAnimationFrame(() => {
      const viewport = body.getBoundingClientRect();
      const message = latest.getBoundingClientRect();
      body.scrollTop += Math.min(
        message.top - viewport.top - 12,
        Math.max(0, message.bottom - viewport.bottom + 12),
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [open, pending, turns, failed]);
  useEffect(() => {
    const form = composer.current;
    if (form?.parentElement?.closest(".reading-dialog-footer")) return;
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
  }, [open]);
  async function ask(text: string) {
    if (!text || pending) return;
    setPending(text);
    setFailed("");
    try {
      conversation.guard();
      const local = pronunciationAnswer(
        text,
        input.selected ?? "",
        reading ?? "",
        turns.length > 0,
      );
      const answer =
        local ?? (await readerAnswer("question", input, turns, text, notes));
      conversation.guard();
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
  const followUp = episode !== undefined || !!sentenceOnly;
  const title = sentenceOnly ? "Passage discussion" : "Ask a follow-up";
  const form = (
    <form
      ref={composer}
      className="follow-composer"
      onSubmit={(e) => {
        e.preventDefault();
        const q = question.trim();
        if (!q || pending) return;
        setQuestion("");
        void ask(q);
      }}
    >
      <label htmlFor={field}>
        {sentenceOnly
          ? "Ask a follow-up"
          : input.selected
            ? `Ask about ${input.selected}`
            : "Ask about this line"}
      </label>
      <textarea
        id={field}
        placeholder={followUp ? "Write a question…" : "What does it mean here?"}
        maxLength={600}
        rows={2}
        className="coast-question-input"
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
      />
      <button
        className="reading-primary"
        aria-label="Ask"
        disabled={!question.trim() || !!pending}
      >
        ↑
      </button>
    </form>
  );
  const messages = (
    <>
      {" "}
      <div
        ref={thread}
        className="reader-thread"
        role="log"
        aria-label="Passage discussion"
      >
        {turns.map((turn, i) => (
          <div className={"reader-message reader-message-" + turn.role} key={i}>
            <strong>{turn.role === "user" ? "You" : "Soak"}</strong>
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
      {!turns.length && !pending && !failed && (
        <div className="study-prompts">
          {(episode !== undefined
            ? ["How is it used here?", "Another example", "How do I read it?"]
            : ["What does it mean here?", "Another example"]
          ).map((q) => (
            <button key={q} type="button" onClick={() => void ask(q)}>
              {q}
            </button>
          ))}
        </div>
      )}
    </>
  );
  if (followUp)
    return (
      <>
        <button
          className={primary ? "coast-sheet-done" : "coast-sheet-row"}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            setOpen(true);
          }}
        >
          {(sentenceOnly || primary) && <Icon name="speech" size={20} />}
          {sentenceOnly ? "Ask about this line" : "Ask a follow-up"}
        </button>
        {open && (
          <ReadingDialog
            title={title}
            onClose={() => setOpen(false)}
            footer={form}
          >
            <div className="review-followup coast-questions">
              {input.selected && (
                <div className="recall-word">
                  <strong lang={input.lang}>{input.selected}</strong>
                  {reading && <span>{reading}</span>}
                  <button
                    aria-label="Play word"
                    onClick={() =>
                      speak(reading || input.selected || "", input.lang)
                    }
                  >
                    <Icon name="volume" size={20} />
                  </button>
                </div>
              )}
              {episode !== undefined && (
                <>
                  <p>{notes}</p>
                  {episode && <h3>{episode}</h3>}
                </>
              )}
              {input.sentence.trim() && (
                <SubtitleContext
                  line={input.sentence}
                  lang={input.lang}
                  focus={input.selected || ""}
                />
              )}
              {sentenceOnly && (
                <details className="discussion-context">
                  <summary>
                    <Icon name="privacy" size={18} />
                    <span>
                      Study context
                      <small>
                        {input.context.trim()
                          ? "Passage and surrounding text"
                          : "Only this passage"}
                      </small>
                    </span>
                  </summary>
                  <p>
                    Asking a question shares this text and the conversation with
                    your AI provider.
                  </p>
                  <p lang={input.lang}>{input.context || input.sentence}</p>
                </details>
              )}
              {messages}
            </div>
          </ReadingDialog>
        )}
      </>
    );
  return (
    <details
      className="reader-disclosure coast-questions"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Ask a follow-up</summary>
      {messages}
      {form}
    </details>
  );
}
