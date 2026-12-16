import { useEffect, useRef, useState } from "react";
import { guardAccount, optionalAccountSubject } from "../lib/accountSubject";
import { api } from "../lib/instances";
import {
  acceptsCollection,
  checkCandidates,
  importVocabulary,
  knownForImport,
  saveKnown,
} from "../lib/vocabularySetup";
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
  const [placing, setPlacing] = useState(false);
  const [note, setNote] = useState("");
  const [list, setList] = useState<string[]>([]);
  const [selected, setSelected] = useState(new Set<string>());
  const [page, setPage] = useState(0);
  const [all, setAll] = useState<string[]>([]);
  const [strong, setStrong] = useState<string[]>([]);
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
  function show(words: string[], preselect = false) {
    setList(words);
    setSelected(new Set(preselect ? words : []));
    setPage(0);
  }
  async function prepare(file?: File) {
    eventIds.current.clear();
    task.current?.abort();
    const check = guardAccount(api);
    const { signal } = (task.current = new AbortController());
    setBusy(file ? "Checking word list" : "Finding familiar words");
    setNote("");
    setAll([]);
    setStrong([]);
    show([]);
    try {
      if (file) {
        const result = await importVocabulary(file, signal);
        check();
        signal.throwIfAborted();
        if (!result.mature.length) {
          setNote("No matching Japanese targets. Try one word per line.");
          return;
        }
        const known = await knownForImport(signal);
        check();
        signal.throwIfAborted();
        const pending = (word: string) => !known.has(word);
        const mature = result.mature.filter(pending);
        const durable = result.strong.filter(pending);
        setAll(mature);
        setStrong(durable);
        show(durable.length ? durable : mature, true);
        setNote(
          mature.length
            ? "Uncheck any words you’re still learning."
            : "All matching words are already known.",
        );
      } else {
        const { words } = await api.wordsList("ja", {
          bucket: "word_box",
          limit: 100,
          sort: "exposures",
        });
        check();
        signal.throwIfAborted();
        const candidates = checkCandidates(words);
        show(candidates.length ? candidates : initial);
        setNote("Select only words you can understand without a hint.");
      }
    } catch {
      if (!signal.aborted)
        setNote("Couldn’t prepare your list. Check the file or connection.");
    } finally {
      if (!signal.aborted) setBusy("");
    }
  }
  async function submit() {
    const { signal } = (task.current = new AbortController());
    const pending = new Set(selected);
    let count = 0;
    setNote("");
    setBusy("Saving known words");
    try {
      checkOwner();
      await saveKnown(
        [...selected],
        signal,
        (word) => {
          pending.delete(word);
          setBusy("Saved " + ++count + " of " + selected.size);
        },
        eventIds.current,
      );
      setNote(count + " marked known. Your other words haven’t changed.");
      show([]);
      setStrong([]);
      setAll([]);
    } catch {
      if (!signal.aborted) {
        show([...pending], true);
        setStrong([]);
        setAll([]);
        setNote(count + " saved. Retry the remaining words.");
      }
    } finally {
      if (!signal.aborted) setBusy("");
    }
  }
  const offset = page * pageSize;
  return (
    <details className="rounded-xl border border-border bg-surface p-4">
      <summary className="cursor-pointer font-medium">
        {welcome ? "Already know some Japanese?" : "Known words"}
      </summary>
      {placing && (
        <JapanesePlacement key={key} close={() => setPlacing(false)} />
      )}
      <fieldset
        hidden={placing}
        disabled={!!busy || placing}
        className="mt-3 min-w-0 space-y-3 text-sm"
      >
        <p className="text-muted">
          Check familiar words or import a Japanese list with one word per line.
          {acceptsCollection() &&
            " Use Anki .colpkg without media for targets at 21+ days."}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button className={link} onClick={() => setPlacing(true)}>
            Placement · 12 words
          </button>
          <button className={link} onClick={() => prepare()}>
            Quick check
          </button>
          <label
            className={
              link +
              " inline-flex items-center cursor-pointer focus-within:underline"
            }
          >
            Import words
            <input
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
          {welcome && (
            <button onClick={finish} className="min-h-11 px-2 text-muted">
              Dismiss
            </button>
          )}
        </div>
        {strong.length > 0 && strong.length !== all.length && (
          <div className="flex flex-wrap gap-2">
            <button className={link} onClick={() => show(strong, true)}>
              180+ days ({strong.length})
            </button>
            <button className={link} onClick={() => show(all, true)}>
              21+ days ({all.length})
            </button>
          </div>
        )}
        <div role="status">
          {busy ? <LoadingLabel>{busy}</LoadingLabel> : note}
        </div>
        {!!list.length && (
          <>
            <div className="flex max-h-56 flex-wrap gap-2 overflow-y-auto">
              {list.slice(offset, offset + pageSize).map((word) => (
                <button
                  key={word}
                  lang="ja"
                  aria-pressed={selected.has(word)}
                  className={
                    "min-h-11 max-w-full break-all rounded-lg px-3 text-base " +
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
            {list.length > pageSize && (
              <div className="flex flex-wrap items-center gap-2">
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
                <button className={link} onClick={() => setSelected(new Set())}>
                  Clear all
                </button>
              </div>
            )}
            <button disabled={!selected.size} className={link} onClick={submit}>
              Mark {selected.size} known on my account
            </button>
          </>
        )}
      </fieldset>
    </details>
  );
}
