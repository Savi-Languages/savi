import LocalReply from "../LocalReply";
import type { OriginalLine } from "./useOriginalLine";
import { optionalAccountSubject } from "../../lib/accountSubject";
import { api } from "../../lib/instances";
import ReadingDialog from "../ReadingDialog";
import LoadingLabel from "../LoadingLabel";
import SubtitleContext from "../SubtitleContext";
import Icon from "../Icon";
import type { SidecarLine } from "../../lib/types";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { stopSpeaking } from "../../lib/speech";
import type {
  useImmersionStudio,
  Answer,
  RecordedLine,
} from "./useImmersionStudio";

export const btn =
  "rounded-lg border border-border bg-surface-2 px-4 py-2 text-text " +
  "disabled:opacity-50";
export const panel =
  "rounded-xl border border-border bg-surface p-5 flex flex-col gap-4";

export function SpeakPracticePrompt({
  title,
  episodeId,
  index,
  line,
  lang,
  replaceDraft,
  confirmReplacement,
  pause,
  original,
  busy,
  practicePrompt,
  response,
  setResponse,
  ask,
  recording,
}: {
  title: string | undefined;
  episodeId: string;
  index: number;
  line: SidecarLine;
  lang: string;
  replaceDraft: boolean;
  confirmReplacement(value: boolean): void;
  pause(): void;
  original: OriginalLine | null;
  busy: boolean;
  practicePrompt: string;
  response: string;
  setResponse(value: string): void;
  ask(task: "prompt" | "feedback"): Promise<void>;
  recording: ReactNode;
}) {
  const [audioBusy, setAudioBusy] = useState(false);
  useLayoutEffect(() => stopSpeaking, [episodeId, index, line.text, lang]);
  return (
    <>
      <div className="practice-art small" />
      <h2>{title}</h2>
      <SubtitleContext
        key={episodeId + index}
        line={line.text}
        lang={lang}
        focus=""
        speechDisabled={audioBusy}
      />
      <button
        className="practice-soft"
        disabled={busy}
        onClick={() => {
          if (response.trim()) confirmReplacement(true);
          else void ask("prompt");
        }}
      >
        <Icon name="speech" size={18} />
        Give me a situation
      </button>
      {replaceDraft && (
        <ReadingDialog
          title="Replace your draft?"
          onClose={() => confirmReplacement(false)}
          footer={
            <button
              className="coast-sheet-done"
              onClick={() => {
                confirmReplacement(false);
                void ask("prompt");
              }}
            >
              Replace draft
            </button>
          }
        >
          <p>
            Your draft stays here until a new situation is ready. Then it will
            be cleared. This request only sends the scene text.
          </p>
          <button
            className="coast-sheet-row"
            onClick={() => confirmReplacement(false)}
          >
            Keep writing
          </button>
        </ReadingDialog>
      )}
      {practicePrompt && <p className="text-lg">{practicePrompt}</p>}
      <LocalReply
        key={JSON.stringify([
          api.baseUrl,
          optionalAccountSubject(api.token),
          episodeId,
          index,
          practicePrompt,
          line.text,
          line.sourceStartMs,
          line.startMs,
          line.endMs,
        ])}
        pause={pause}
        original={original}
        onAudioBusy={setAudioBusy}
      />
      <label className="flex flex-col gap-2">
        Your response
        <textarea
          placeholder="Write your reply…"
          value={response}
          readOnly={busy}
          onChange={(e) => setResponse(e.target.value)}
          aria-label="Your response"
        />
      </label>
      <button
        className="practice-primary"
        disabled={busy || !response.trim()}
        onClick={() => void ask("feedback")}
      >
        Get feedback
      </button>
      <p className="text-xs text-muted">
        A new situation shares scene text with Soak’s AI provider. Choose “Get
        feedback” to share your typed reply. Your review grades stay the same.
      </p>

      {recording}
    </>
  );
}

export function SearchPracticePrompt({
  intention,
  setIntention,
  busy,
  ask,
  scopeCount,
  answer,
}: {
  intention: string;
  setIntention(value: string): void;
  busy: boolean;
  ask(task: "search"): Promise<void>;
  scopeCount: number;
  answer: Answer | null;
}) {
  return (
    <>
      <label>
        What do you want to express?
        <input
          value={intention}
          readOnly={busy}
          onChange={(e) => setIntention(e.target.value)}
          placeholder="Ask for directions politely"
          aria-label="Intention"
        />
      </label>
      <div className="practice-picks">
        {["Order tea", "Ask for directions", "Ask for more"].map((s) => (
          <button key={s} disabled={busy} onClick={() => setIntention(s)}>
            {s}
          </button>
        ))}
      </div>
      <button
        className="practice-primary"
        disabled={busy || !intention.trim()}
        onClick={() => void ask("search")}
      >
        <Icon name="search" size={18} />
        {busy ? "Working…" : "Find examples"}
      </button>
      <p>
        Soak sends up to 300 recorded lines to your AI provider. Literal matches
        and the current episode come first.{" "}
        {scopeCount > 0 && "Last search: " + scopeCount + " lines."}
      </p>
      {!answer && <div className="practice-art" />}
    </>
  );
}

export function PracticeGuidance({
  answer,
  tab,
  searched,
  lang,
  busy,
  checking,
  savedMoment,
  saveMoment,
  saving,
  model,
}: {
  answer: Answer;
  tab: string;
  searched: RecordedLine[];
  lang: string;
  busy: boolean;
  checking: boolean;
  savedMoment: ReturnType<typeof useImmersionStudio>["moments"]["savedMoment"];
  saveMoment: ReturnType<typeof useImmersionStudio>["moments"]["saveMoment"];
  saving: string | undefined;
  model: string;
}) {
  return (
    <div className={panel}>
      {answer.explanation && <p>{answer.explanation}</p>}
      {answer.feedback && <p>{answer.feedback}</p>}
      {tab === "search" &&
        searched.map((r) => (
          <div key={r.id} className="border-t border-border pt-3">
            <p lang={lang} className="text-lg">
              {r.line.text}
            </p>
            <p className="text-sm text-muted">
              {r.episode.show} · {r.episode.title}
            </p>
            <button
              className={btn}
              disabled={
                checking || busy || savedMoment(r.episode, r.line).saved
              }
              onClick={() => void saveMoment(r)}
            >
              {busy && saving === r.id ? (
                <LoadingLabel>Saving…</LoadingLabel>
              ) : savedMoment(r.episode, r.line).saved ? (
                "Saved"
              ) : (
                "Save moment"
              )}
            </button>
          </div>
        ))}
      {answer.alternatives.length > 0 && (
        <details>
          <summary>Other ways to say it (AI examples)</summary>
          {answer.alternatives.map((a, i) => (
            <p key={i} lang={lang}>
              {a}
            </p>
          ))}
        </details>
      )}
      <p className="text-xs text-muted">
        {model} · Generated guidance can be mistaken; original subtitle
        quotations are shown separately.
      </p>
    </div>
  );
}
