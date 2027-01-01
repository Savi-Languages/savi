import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import {
  ImmersionInbox,
  incomingShares,
  type IncomingShare,
  type InboxItem,
} from "../lib/immersionInbox";
import { readingAccountScope } from "../lib/readingRepository";
import ReadingDialog from "./ReadingDialog";
import { articleReaderEnabled } from "../lib/articleReader";
import InboxArticle from "./InboxArticle";
import InboxFilePicker, { type FailedFile } from "./InboxFilePicker";
import { InboxDrive, useInboxDrive } from "./InboxDrive";
import ReadingImport from "./ReadingImport";
import { RecordingPreview } from "./TranscriptClip";
import "../coast/inbox.css";

type Selection = { item: InboxItem; file: File; text?: string };

function Captured({ at }: { at: number }) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return null;
  return (
    <time dateTime={date.toISOString()}>
      Saved{" "}
      {date.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })}
    </time>
  );
}

function ImagePreview({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return url ? <img src={url} alt="Shared screenshot" /> : null;
}

export default function Inbox(props: ComponentProps<typeof ReadingImport>) {
  return <AccountInbox key={props.repository.scope} {...props} />;
}

function AccountInbox(props: ComponentProps<typeof ReadingImport>) {
  const { repository, onClose, onAdded } = props;
  const store = useMemo(
    () =>
      new ImmersionInbox(
        repository.cache,
        repository.scope,
        readingAccountScope,
      ),
    [repository],
  );
  const [pending, setPending] = useState<IncomingShare[]>([]);
  const [rows, setRows] = useState<InboxItem[]>([]);
  const [passage, type] = useState("");
  const [failed, setFailed] = useState<FailedFile>();
  const [error, fail] = useState("");
  const [saving, lock] = useState(false);
  const [selection, select] = useState<Selection>();
  const [article, read] = useState(false);
  const [initial, start] = useState<File>();
  const [notes, transcribe] = useState("");
  const reload = useRef<(() => void) | undefined>(undefined);
  const refreshList = useCallback(() => reload.current?.(), []);
  const transfers = useInboxDrive(store, refreshList);
  const busy = saving || transfers.working;
  const title = useRef<HTMLHeadingElement>(null);
  const inbox = useRef<HTMLElement>(null);
  const previous = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (selection) {
      previous.current = selection.item.id;
      // The dialog keeps its scroll offset when replacing a long list.
      title.current?.focus({ preventScroll: true });
      title.current?.scrollIntoView?.({ block: "start", behavior: "instant" });
    }
  }, [selection, initial]);

  useLayoutEffect(() => {
    if (selection || busy || !previous.current) return;
    // A native or Drive share may finish populating the list after Back.
    // Never take focus away from a learner who has started another entry.
    if (inbox.current?.contains(document.activeElement)) {
      previous.current = null;
      return;
    }
    const buttons = inbox.current?.querySelectorAll("button[data-inbox-row]");
    const row = Array.from(buttons ?? []).find(
      (node) => node.getAttribute("data-inbox-row") === previous.current,
    );
    if (row instanceof HTMLButtonElement) {
      row.focus();
      previous.current = null;
    }
  }, [selection, busy, rows]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    lock(true);
    fail("");
    try {
      await action();
    } catch (e) {
      fail(e instanceof Error ? e.message : "Could not save. Retry.");
    } finally {
      reload.current?.();
      lock(false);
    }
  }
  useEffect(() => {
    let latest = 0;
    function refresh() {
      const request = ++latest;
      void incomingShares().then(
        (items) => {
          if (request === latest) setPending(items);
        },
        () => {
          if (request === latest)
            fail("Cannot read shares. Reopen your inbox.");
        },
      );
      void store.list().then(
        (entries) => {
          if (request === latest) setRows(entries);
        },
        () => {
          if (request === latest) fail("Cannot open the inbox. Try again.");
        },
      );
    }
    reload.current = refresh;
    refresh();
    window.addEventListener("soak-inbox", refresh);
    return () => {
      latest++;
      reload.current = undefined;
      window.removeEventListener("soak-inbox", refresh);
    };
  }, [store]);
  function save(file: File, submitted: string) {
    void run(async () => {
      await store.add(file);
      type((current) => (current === submitted ? "" : current));
    });
  }
  async function show(item: InboxItem) {
    const file = await store.file(item.id);
    const text = item.articleSource
      ? await file.text()
      : ["Text", "Link", "Subtitles"].includes(item.kind)
        ? await file.slice(0, 2000).text()
        : undefined;
    if (text !== undefined) store.guard();
    transcribe("");
    select({ item, file, text });
  }
  if (article) {
    return (
      <InboxArticle
        key={repository.scope}
        store={store}
        saving={saving}
        error={error}
        onClose={() => {
          if (saving) return;
          fail("");
          read(false);
        }}
        onSave={(text, url) =>
          void run(async () => {
            await show(await store.addArticle(text, url));
            read(false);
          })
        }
      />
    );
  }
  if (selection && initial) {
    const { item } = selection;
    const audio = item.kind === "Audio";
    return (
      <ReadingImport
        {...props}
        initialAudio={audio ? initial : undefined}
        initialText={audio ? undefined : initial}
        draftId={"inbox-" + item.id}
        inboxId={item.id}
        onClose={() => start(undefined)}
        onAdded={(id) => {
          if (item.articleSource) return onAdded(id);
          void transfers.sync.remove(item.id).then(
            () => onAdded(id),
            () => {
              start(undefined);
              fail(
                "Import saved. Remove the local copy when storage is ready.",
              );
            },
          );
        }}
      />
    );
  }
  function back() {
    if (selection) select(undefined);
    else onClose();
  }
  return (
    <ReadingDialog page title="Immersion inbox" onClose={back}>
      <section className="coast-inbox" ref={inbox}>
        {selection ? (
          <>
            <h3 ref={title} tabIndex={-1}>
              {selection.item.title}
            </h3>
            <small>
              <Captured at={selection.item.at} />
            </small>
            {selection.item.articleSource && (
              <small>Source · {selection.item.articleSource}</small>
            )}
            {selection.text && (
              <p
                className={
                  selection.item.articleSource ? "coast-excerpt" : undefined
                }
              >
                {selection.text}
              </p>
            )}
            {selection.item.kind === "Audio" && (
              <RecordingPreview file={selection.file} />
            )}
            {selection.item.kind === "Screenshot" && (
              <>
                <ImagePreview file={selection.file} />
                <label>
                  Text from screenshot
                  <textarea
                    value={notes}
                    onChange={(e) => transcribe(e.target.value)}
                  />
                </label>
              </>
            )}
            {selection.item.articleSource ? (
              <p>
                Importing syncs the selected text and title to your library.
                Your original selection and source stay in this inbox until you
                remove them.
              </p>
            ) : (
              <p>
                Importing adds the text, title and timings to your synced
                reading library. Links stay as text. Audio is transcribed on
                this device. Import does not upload the original file.
              </p>
            )}
            <button
              className="coast-sheet-done"
              disabled={
                busy || (selection.item.kind === "Screenshot" && !notes.trim())
              }
              onClick={() =>
                start(
                  selection.item.kind === "Screenshot"
                    ? new File([notes], "Screenshot.txt", {
                        type: "text/plain",
                      })
                    : selection.file,
                )
              }
            >
              Review import
            </button>
            <button onClick={back}>Keep in inbox</button>
            {!selection.item.articleSource && (
              <InboxDrive
                controls={transfers}
                disabled={busy}
                item={
                  rows.find((row) => row.id === selection.item.id) ??
                  selection.item
                }
              />
            )}
          </>
        ) : (
          <>
            <p>
              New items stay here until you import or sync them. Saved links are
              never fetched.
            </p>
            {pending.map((share) => (
              <article key={share.id}>
                <button
                  className="coast-sheet-row"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const item = await store.add(
                        await share.read(),
                        share.capturedAt,
                      );
                      const file = await store.file(item.id);
                      await share.discard();
                      setPending((items) =>
                        items.filter((row) => row.id !== share.id),
                      );
                      const text = ["Text", "Link", "Subtitles"].includes(
                        item.kind,
                      )
                        ? await file.slice(0, 2000).text()
                        : undefined;
                      transcribe("");
                      select({ item, file, text });
                    })
                  }
                >
                  Review {share.label}
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await share.discard();
                      setPending((items) =>
                        items.filter((row) => row.id !== share.id),
                      );
                    })
                  }
                >
                  Remove
                </button>
              </article>
            ))}
            <label>
              Link or text
              <textarea
                value={passage}
                onChange={(e) => type(e.target.value)}
              />
            </label>
            <button
              className="coast-sheet-done"
              disabled={busy || !passage.trim()}
              onClick={() =>
                save(
                  new File(
                    [passage.trim()],
                    /^https?:/i.test(passage.trim())
                      ? "Link.txt"
                      : "Passage.txt",
                    { type: "text/plain" },
                  ),
                  passage,
                )
              }
            >
              Save in inbox
            </button>
            <InboxFilePicker
              store={store}
              busy={busy}
              run={run}
              failed={failed}
              setFailed={setFailed}
            />
            <p>
              Audio up to 32 MiB. Text, subtitles, PDFs and screenshots up to 16
              MiB.
            </p>
            {articleReaderEnabled() && (
              <button
                disabled={busy}
                onClick={() => {
                  fail("");
                  read(true);
                }}
              >
                Read a public article
              </button>
            )}
            <h3>Pending ({rows.length})</h3>
            {rows.map((item) => (
              <article key={item.id}>
                <button
                  className="coast-sheet-row"
                  data-inbox-row={item.id}
                  disabled={busy}
                  onClick={() => void run(() => show(item))}
                >
                  <span>
                    {item.title}
                    <small>
                      {item.kind} · {Math.ceil(item.size / 1024)} KiB
                      <br />
                      <Captured at={item.at} />
                      {item.articleSource && (
                        <>
                          <br />
                          {item.articleSource}
                        </>
                      )}
                      {item.transfer &&
                        item.transfer.connection ===
                          transfers.connection?.id && (
                          <>
                            <br />
                            {item.transfer.state === "queued"
                              ? "Waiting to sync"
                              : "Saved to Drive"}
                          </>
                        )}
                    </small>
                  </span>
                </button>
                <button
                  disabled={busy}
                  aria-label={"Remove " + item.title}
                  onClick={() => void run(() => transfers.sync.remove(item.id))}
                >
                  Remove
                </button>
              </article>
            ))}
            <InboxDrive controls={transfers} disabled={busy} />
            {transfers.remote.map((copy) => (
              <article key={copy.key}>
                <button
                  className="coast-sheet-row"
                  disabled={busy || !transfers.connection}
                  onClick={() =>
                    void run(async () => {
                      const here = await transfers.sync.receive(
                        copy,
                        transfers.connection?.id,
                      );
                      await show(here);
                      await transfers.retry();
                    })
                  }
                >
                  <span>
                    Open from Drive · {copy.title}
                    <small>
                      {Math.ceil(copy.size / 1024)} KiB ·{" "}
                      <Captured at={copy.at} />
                    </small>
                  </span>
                </button>
              </article>
            ))}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    </ReadingDialog>
  );
}
