import Icon from "./Icon";
import {
  refreshAnkiKnowledge,
  useAnkiKnowledgeStatus,
} from "../lib/ankiKnowledge";
import { useEffect, useMemo, useRef, useState } from "react";
import { guardAccount, optionalAccountSubject } from "../lib/accountSubject";
import { api } from "../lib/instances";
import { withRequestTimeout } from "../lib/requestTimeout";
import {
  acceptsCollection,
  checkCandidates,
  importVocabulary,
  knownForImport,
  saveKnown,
  VocabularyFileError,
} from "../lib/vocabularySetup";
import { Glyph } from "../coast/studio/Glyph";
import ReadingDialog from "./ReadingDialog";
import "./vocabularySetup.css";
import LoadingLabel from "./LoadingLabel";
import JapanesePlacement from "./JapanesePlacement";

const link = "min-h-11 px-2 text-sm font-medium text-accent";
const initial = [
  "今日",
  "時間",
  "仕事",
  "大丈夫",
  "必要",
  "経験",
  "原因",
  "状況",
  "判断",
  "影響",
];
const pageSize = 30;

export default function VocabularySetup({ welcome = false }) {
  const scope = JSON.stringify([
    api.baseUrl,
    optionalAccountSubject(api.token),
  ]);
  return <ScopedSetup key={scope} welcome={welcome} />;
}
function ScopedSetup({ welcome = false }) {
  const owner = optionalAccountSubject(api.token);
  const eventIds = useRef(new Map<string, string>());
  const [checkOwner] = useState(() => guardAccount(api));
  const key = JSON.stringify(["vocab-setup", api.baseUrl, owner]);
  const [closed, setClosed] = useState(() => {
    try {
      return localStorage.getItem(key) === "done";
    } catch {
      return false;
    }
  });
  const [busy, setBusy] = useState("");
  const [open, setOpen] = useState(false);
  const [importing, importCards] = useState(false);
  const knowledge = useAnkiKnowledgeStatus();
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState("");
  const [placing, setPlacing] = useState(false);
  const [note, setNote] = useState("");
  const [strongOnly, setStrongOnly] = useState(false);
  const [selected, setSelected] = useState(new Set<string>());
  const [page, setPage] = useState(0);
  const [all, setAll] = useState<string[]>([]);
  const [strong, setStrong] = useState<string[]>([]);
  const list = strongOnly ? strong : all;
  // Keep choices across filters, but save only the active maturity range.
  const checked = useMemo(
    () => list.filter((word) => selected.has(word)),
    [list, selected],
  );
  const [summary, setSummary] = useState("");
  const [failedFile, retryFile] = useState<File>();
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), [key]);

  if (!owner || (welcome && closed)) return null;
  const finish = () => {
    try {
      localStorage.setItem(key, "done");
    } catch {
      /* session only */
    }
    setClosed(true);
  };
  function filterByMaturity(onlyStrong: boolean) {
    setStrongOnly(onlyStrong);
    setPage(0);
  }
  function show(words: string[], preselect = false, durable: string[] = []) {
    setAll(words);
    setStrong(durable);
    filterByMaturity(durable.length > 0);
    setSelected(new Set(preselect ? words : []));
  }
  function cancel() {
    task.current?.abort();
    setBusy("");
    setOpen(false);
    setNote("");
    setSummary("");
    setText("");
    setPaste(false);
    retryFile(undefined);
    show([]);
  }
  async function prepare(file?: File) {
    setSummary("");
    retryFile(undefined);
    eventIds.current.clear();
    task.current?.abort();
    const check = guardAccount(api);
    const { signal } = (task.current = new AbortController());
    setBusy(file ? "Checking word list" : "Finding familiar words");
    setNote("");
    show([]);
    try {
      if (file) {
        const result = await importVocabulary(file, signal);
        check();
        signal.throwIfAborted();
        function describe(fresh: number) {
          setSummary(
            [
              "New targets · " + fresh,
              "Already known · " + (result.mature.length - fresh),
              "Duplicate targets · " + result.duplicates,
              "Unsupported or ineligible " +
                result.unit +
                " · " +
                result.excluded,
            ].join("\n"),
          );
        }
        if (!result.mature.length) {
          describe(0);
          setNote("No matching Japanese targets. Try one word per line.");
          return;
        }
        const known = await knownForImport(signal);
        check();
        signal.throwIfAborted();
        const pending = (word: string) => !known.has(word);
        const mature = result.mature.filter(pending);
        const durable = result.strong.filter(pending);
        describe(mature.length);
        show(mature, true, durable);
        setNote(
          mature.length
            ? "Uncheck any words you’re still learning."
            : "All matching words are already known.",
        );
      } else {
        const { words } = await withRequestTimeout(() =>
          api.wordsList("ja", {
            bucket: "word_box",
            limit: 100,
            sort: "exposures",
          }),
        );
        check();
        signal.throwIfAborted();
        const candidates = checkCandidates(words);
        show(candidates.length ? candidates : initial);
        setNote("Select only words you can understand without a hint.");
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof VocabularyFileError) {
        setNote(error.message);
        setPaste(true);
      } else {
        retryFile(file);
        setNote("Couldn’t prepare your list. Check the file or connection.");
      }
    } finally {
      if (!signal.aborted) setBusy("");
    }
  }
  async function submit() {
    const { signal } = (task.current = new AbortController());
    const pending = new Set(checked);
    let count = 0;
    setNote("");
    setBusy("Saving known words");
    try {
      checkOwner();
      await saveKnown(
        checked,
        signal,
        (word) => {
          pending.delete(word);
          setBusy("Saved " + ++count + " of " + checked.length);
        },
        eventIds.current,
      );
      checkOwner();
      signal.throwIfAborted();
      setSummary("");
      setNote(count + " marked known. Your other words haven’t changed.");
      show([]);
    } catch {
      if (!signal.aborted) {
        show([...pending], true);
        setSummary("");
        setNote(
          count +
            " confirmed. Retry the remaining " +
            pending.size +
            (pending.size === 1 ? " word." : " words."),
        );
      }
    } finally {
      if (!signal.aborted) setBusy("");
    }
  }
  const offset = page * pageSize;
  return (
    <>
      <button className="vocab-entry" onClick={() => setOpen(true)}>
        <span>
          <Glyph name={welcome ? "Languages" : "Check"} />
        </span>
        <strong>
          {welcome ? "Starting vocabulary" : "Known words"}
          <small>Tell Soak what you know</small>
        </strong>
        <Glyph name="Step" />
      </button>

      {!welcome && (
        <button className="vocab-entry" onClick={() => importCards(true)}>
          <span>
            <Glyph name="Import" />
          </span>
          <strong>
            Import from Anki<small>Bring known words into Soak</small>
          </strong>
          <Glyph name="Step" />
        </button>
      )}
      {importing && (
        <ReadingDialog
          title="Import from Anki"
          onClose={() => importCards(false)}
          footer={
            <label className="coast-sheet-done anki-input">
              Choose{" "}
              {acceptsCollection() ? "collection or word list" : "word list"}
              <input
                type="file"
                aria-label="Choose Anki file"
                className="sr-only"
                accept={acceptsCollection() ? ".colpkg,.txt" : ".txt"}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  importCards(false);
                  setPlacing(false);
                  setPaste(false);
                  setOpen(true);
                  void prepare(file);
                }}
              />
            </label>
          }
        >
          <p className="anki-preview-copy">
            Bring Japanese words into Soak with a one-time, read-only import.
          </p>
          <div className="coast-sheet-row">
            <Icon name="book" />
            <span>
              What comes in
              <small>
                {acceptsCollection()
                  ? "Japanese targets with intervals of 21+ days."
                  : "A text file with one Japanese word per line."}
              </small>
            </span>
          </div>
          <div className="coast-sheet-row">
            <Icon name="privacy" />
            <span>
              What stays private
              <small>
                Soak reads the file on this device. No Anki password is needed.
              </small>
            </span>
          </div>
          <div className="coast-sheet-row">
            <Icon name="copies" />
            <span>
              Existing words
              <small>
                Soak skips known words. Review the rest before you mark them
                known.
              </small>
            </span>
          </div>
          {knowledge.state === "idle" && knowledge.note ? (
            <p className="anki-sync-note">
              You’ll choose which words to add. This import won’t change your
              Anki collection.
            </p>
          ) : (
            <>
              <button
                className="coast-sheet-row"
                disabled={knowledge.state === "syncing"}
                onClick={() => void refreshAnkiKnowledge("ja", { force: true })}
              >
                <Icon name="refresh" />
                <span>
                  Refresh study history
                  <small>
                    Read from your configured device or AnkiConnect.
                  </small>
                </span>
              </button>
              <p className="anki-sync-note" role="status">
                {knowledge.state === "syncing"
                  ? "Checking Anki…"
                  : (knowledge.note ??
                    (knowledge.state === "ready"
                      ? knowledge.entries + " entries synced"
                      : ""))}
              </p>
            </>
          )}
        </ReadingDialog>
      )}
      {open && (
        <ReadingDialog
          page
          title="Starting vocabulary"
          onClose={() => {
            if (placing) setPlacing(false);
            else cancel();
          }}
        >
          <div className="vocab-setup">
            {placing && (
              <JapanesePlacement key={key} close={() => setPlacing(false)} />
            )}
            <fieldset
              hidden={placing}
              disabled={!!busy || placing}
              className="mt-3 min-w-0 space-y-3 text-sm"
            >
              <p className="text-muted">
                Only select words you understand without a hint. You can change
                a word’s status later.
              </p>
              <button
                className="vocab-entry"
                aria-label="Quick check"
                onClick={() => {
                  setPaste(false);
                  void prepare();
                }}
              >
                <span>
                  <Glyph name="Check" />
                </span>
                <strong>
                  Quick check<small>Choose familiar Japanese words</small>
                </strong>
                <Glyph name="Step" />
              </button>
              <button
                className="vocab-entry"
                aria-expanded={paste}
                onClick={() => setPaste(!paste)}
              >
                <span>
                  <Glyph name="Import" />
                </span>
                <strong>
                  Import known words
                  <small>Paste a list or open a text file</small>
                </strong>
                <Glyph name="Step" />
              </button>
              {paste && (
                <div className="vocab-paste">
                  <label>
                    One word per line
                    <textarea
                      className="block w-full rounded-xl bg-surface-2 p-3"
                      rows={4}
                      value={text}
                      onChange={(e) => {
                        setText(e.target.value);
                        setSummary("");
                        retryFile(undefined);
                        show([]);
                        setNote("");
                      }}
                    />
                  </label>
                  <button
                    disabled={!text.trim()}
                    className={link}
                    onClick={() =>
                      void prepare(
                        new File([text], "words.txt", { type: "text/plain" }),
                      )
                    }
                  >
                    Preview words
                  </button>
                  <label
                    className={
                      link +
                      " inline-flex items-center cursor-pointer " +
                      "focus-within:underline"
                    }
                  >
                    Open file
                    <input
                      aria-label="Import words"
                      type="file"
                      className="sr-only"
                      accept={acceptsCollection() ? ".txt,.colpkg" : ".txt"}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (file) void prepare(file);
                      }}
                    />
                  </label>
                  {acceptsCollection() && (
                    <p>
                      Use an Anki .colpkg without media for targets at 21+ days.
                    </p>
                  )}
                </div>
              )}
              <button className={link} onClick={() => setPlacing(true)}>
                Placement · 12 words
              </button>
              {welcome && (
                <button onClick={finish} className="min-h-11 px-2 text-muted">
                  Dismiss
                </button>
              )}
              {strong.length > 0 && strong.length !== all.length && (
                <div className="flex flex-wrap gap-2">
                  <button
                    className={link}
                    aria-pressed={strongOnly}
                    onClick={() => filterByMaturity(true)}
                  >
                    180+ days ({strong.length})
                  </button>
                  <button
                    className={link}
                    aria-pressed={!strongOnly}
                    onClick={() => filterByMaturity(false)}
                  >
                    21+ days ({all.length})
                  </button>
                </div>
              )}
              {summary && (
                <section aria-label="Import preview">
                  {summary.split("\n").map((row) => (
                    <p key={row}>{row}</p>
                  ))}
                  <small>
                    Only checked words will be marked known. Your file and card
                    schedules stay unchanged.
                  </small>
                </section>
              )}
              {failedFile && (
                <button
                  className={link}
                  onClick={() => void prepare(failedFile)}
                >
                  Retry preview
                </button>
              )}
              <div role="status">
                {busy ? <LoadingLabel>{busy}</LoadingLabel> : note}
              </div>
              {!!list.length && (
                <>
                  <div
                    className={
                      "flex max-h-56 flex-wrap gap-2 " + "overflow-y-auto"
                    }
                  >
                    {list.slice(offset, offset + pageSize).map((word) => (
                      <button
                        key={word}
                        lang="ja"
                        aria-pressed={selected.has(word)}
                        className={
                          "min-h-11 max-w-full break-all " +
                          "rounded-lg px-3 text-base " +
                          (selected.has(word)
                            ? "bg-accent-dim text-accent"
                            : "bg-surface-2")
                        }
                        onClick={() => {
                          const next = new Set(selected);
                          if (next.has(word)) next.delete(word);
                          else next.add(word);
                          setSelected(next);
                        }}
                      >
                        {word}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {list.length > pageSize && (
                      <>
                        <button
                          className={link}
                          disabled={!page}
                          onClick={() => setPage(page - 1)}
                        >
                          Previous
                        </button>
                        {page + 1} / {Math.ceil(list.length / pageSize)}
                        <button
                          className={link}
                          disabled={offset + pageSize >= list.length}
                          onClick={() => setPage(page + 1)}
                        >
                          Next
                        </button>
                      </>
                    )}
                    <button
                      className={link}
                      disabled={!selected.size}
                      onClick={() => setSelected(new Set())}
                    >
                      Clear all
                    </button>
                  </div>
                  <button
                    disabled={!checked.length}
                    className="vocab-save"
                    onClick={submit}
                  >
                    Mark {checked.length} known on my account
                  </button>
                </>
              )}
            </fieldset>
          </div>
        </ReadingDialog>
      )}
    </>
  );
}
