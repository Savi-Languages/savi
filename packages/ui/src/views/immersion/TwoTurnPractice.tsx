import { useEffect, useRef, useState } from "react";
import {
  ReadingRepository,
  readingAccountScope,
} from "../../lib/readingRepository";
import { historyCache } from "../../lib/wordHistory";
import {
  goals,
  showsWord,
  readyForRecall,
  type PracticeAction,
  type SpeakingGoal,
  type SpeakingWord,
} from "../../lib/spokenPractice";
import ConversationTurn from "./ConversationTurn";

function localPractice(lang: string) {
  const repo = new ReadingRepository();
  const store = historyCache(repo.cache, repo.scope, lang);
  const check = () => {
    if (readingAccountScope() !== repo.scope) throw Error("Account changed");
  };
  return { store, check };
}

export default function TwoTurnPractice({
  lang,
  line,
}: {
  lang: string;
  line?: string;
}) {
  const connection = useRef<ReturnType<typeof localPractice>>(undefined);
  const saving = useRef(false);
  const [words, setWords] = useState<SpeakingWord[]>();
  const [goal, setGoal] = useState<SpeakingGoal>("plan");
  const [term, setTerm] = useState("");
  const [word, choose] = useState<SpeakingWord>();
  const [later, setLater] = useState(false);
  const [browse, setBrowse] = useState(false);
  const [records, setRecords] = useState(false);
  const [managing, manage] = useState(false);
  const [prompted, setPrompted] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [stage, show] = useState<"choose" | "turn" | "check" | "end">("choose");
  useEffect(() => {
    let live = true;
    async function load() {
      try {
        const local = localPractice(lang);
        const recent = await local.store.practiceWords();
        const hasCounts = await local.store.hasSpeakingRecords();
        local.check();
        if (!live) return;
        if (line) {
          const match = recent.find(
            (w) => !readyForRecall(w, Date.now()) && showsWord(line, w.term),
          );
          if (match) setTerm(match.term);
        }
        setRecords(hasCounts);
        connection.current = local;
        setWords(recent);
      } catch {
        if (live) setWords([]);
      }
    }
    void load();
    return () => {
      live = false;
      connection.current = undefined;
    };
  }, [lang, line]);

  function end(message: string) {
    setNotice(message);
    show("end");
  }
  async function update(...change: [SpeakingWord, PracticeAction] | ["clear"]) {
    const local = connection.current;
    if (!local || saving.current) return;
    saving.current = true;
    setBusy(true);
    const check = () => {
      if (local !== connection.current) throw Error("Left practice");
      local.check();
    };
    try {
      if (change[0] === "clear") {
        if (!managing) return;
        await local.store.clearSpeakingRecords(check);
        choose(undefined);
        end("Speaking counts removed. Word history is unchanged.");
        return;
      }
      const [item, action] = change;
      const next = action === "start" ? (item.practice?.goal ?? goal) : goal;
      const saved = await local.store.updatePractice(item, next, action, check);
      check();
      choose(saved);
      if (action === "start") {
        setGoal(next);
        setTerm(item.term);
        setLater(true);
        show("turn");
      } else {
        end(
          action === "forget"
            ? "Speaking counts removed. Word history is unchanged."
            : "Self-check saved on this device.",
        );
      }
    } catch {
      if (local === connection.current) {
        choose(undefined);
        end("Couldn’t update this word. Reopen practice to check it.");
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  if (!words) return <p role="status">Checking recent words…</p>;
  if (stage === "turn")
    return (
      <ConversationTurn
        term={term}
        lang={lang}
        goal={goal}
        later={later}
        finish={(hint) => {
          setPrompted(hint);
          show("check");
        }}
        skip={() => end("Scene skipped. No use recorded.")}
      />
    );
  if (stage === "end")
    return (
      <>
        <p role="status">{notice}</p>
        {word?.practice && (
          <section className="coast-reply" aria-label="Your self-checks">
            <strong lang={lang}>{word.term}</strong>
            <p>
              Prompted {word.practice.prompted} · Unaided{" "}
              {word.practice.independent}
            </p>
            <p>Try another setting after 24 hours without a new encounter.</p>
            <button disabled={busy} onClick={() => void update(word, "forget")}>
              Forget speaking counts
            </button>
          </section>
        )}
      </>
    );
  if (stage === "check")
    return (
      <>
        <h2>
          Did you say <strong lang={lang}>{term}</strong>?
        </h2>
        {word ? (
          <>
            <p>
              {prompted
                ? "The word was visible. Count this as prompted practice."
                : "Only count it as unaided if you used it without a hint."}
            </p>
            <p>
              Save your count, goal and time with this device’s word history.
              Clearing the word or replacing its offline history removes the
              count. This does not change grades.
            </p>
            <button
              className="practice-primary"
              disabled={busy}
              onClick={() =>
                void update(word, prompted ? "prompted" : "independent")
              }
            >
              {prompted ? "Save prompted use" : "Save unaided use"}
            </button>
            <button
              className="practice-soft"
              disabled={busy}
              onClick={() => end("No use recorded.")}
            >
              Finish without saving
            </button>
          </>
        ) : (
          <p>
            Personal practice only. Choose a recent word from history to keep a
            self-check for another day.
          </p>
        )}
      </>
    );

  if (managing)
    return (
      <>
        <h2>Forget speaking counts?</h2>
        <p>
          This removes all speaking self-checks in this language from this
          device, including older words. Word history and grades stay unchanged.
        </p>
        <button
          className="practice-primary"
          disabled={busy}
          onClick={() => manage(false)}
        >
          Keep counts
        </button>
        <button
          className="practice-soft"
          disabled={busy}
          onClick={() => void update("clear")}
        >
          Forget all counts for this language
        </button>
      </>
    );
  const settings = records && (
    <button
      className="practice-soft"
      disabled={busy}
      onClick={() => manage(true)}
    >
      Manage speaking counts
    </button>
  );
  const now = Date.now();
  const due = !line && !browse && words.find((w) => readyForRecall(w, now));
  if (due)
    return (
      <>
        <h2>A new setting is ready</h2>
        <p>
          Try two replies before seeing the word. Opening this scene restarts
          its 24-hour wait on this device. You can ask for a hint.
        </p>
        <button
          className="practice-primary"
          disabled={busy}
          onClick={() => void update(due, "start")}
        >
          Try a new scene
        </button>
        <button
          className="practice-soft"
          disabled={busy}
          onClick={() => setBrowse(true)}
        >
          Choose another word
        </button>
        {settings}
      </>
    );

  const recent = words.filter((w) => !readyForRecall(w, now));
  const selected = recent.find((w) => w.term === term.trim());
  return (
    <>
      <p>
        Reply aloud in the language you’re studying. This exercise works
        offline. There’s no transcription, pronunciation score or upload.
      </p>
      {line && <p lang={lang}>{line}</p>}
      {recent.length > 0 && (
        <label>
          Recent words
          <select
            aria-label="Recent words"
            value={selected?.term ?? ""}
            onChange={(e) => setTerm(e.target.value)}
          >
            <option value="">Choose from this device</option>
            {recent.map((w) => (
              <option lang={lang} key={w.term} value={w.term}>
                {w.term}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Word to practice
        <input
          aria-label="Word to practice"
          lang={lang}
          autoComplete="off"
          spellCheck={false}
          maxLength={80}
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="A word you recently heard"
        />
      </label>
      <label>
        Conversation goal
        <select
          aria-label="Conversation goal"
          value={goal}
          onChange={(e) => setGoal(e.target.value as SpeakingGoal)}
        >
          {Object.entries(goals).map(([key, title]) => (
            <option key={key} value={key}>
              {title}
            </option>
          ))}
        </select>
      </label>
      <button
        className="practice-primary"
        disabled={!term.trim() || busy}
        onClick={() => {
          setTerm(term.trim());
          choose(selected);
          show("turn");
        }}
      >
        Start conversation
      </button>
      {selected?.practice && (
        <button
          className="practice-soft"
          disabled={busy}
          onClick={() => void update(selected, "forget")}
        >
          Forget speaking counts
        </button>
      )}
      {settings}
    </>
  );
}
