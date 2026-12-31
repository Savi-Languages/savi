import {
  useEffect,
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
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  const [selection, select] = useState<Selection>();
  const [initial, start] = useState<File>();
  const [notes, transcribe] = useState("");
  const reload = useRef<(() => void) | undefined>(undefined);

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
  function save(file: File, submitted?: string) {
    void run(async () => {
      await store.add(file);
      if (submitted !== undefined)
        type((current) => (current === submitted ? "" : current));
    });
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
          void store.remove(item.id).then(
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
      <section className="coast-inbox">
        {selection ? (
          <>
            <h3>{selection.item.title}</h3>
            <small>
              <Captured at={selection.item.at} />
            </small>
            {selection.text && <p>{selection.text}</p>}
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
            <p>
              Importing adds the text, title and timings to your synced reading
              library. Links stay as text. Audio is transcribed on this device.
              Original media and images stay here.
            </p>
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
          </>
        ) : (
          <>
            <p>
              Only on this device until you import. Links are never fetched.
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
            <label>
              Choose a file
              <input
                type="file"
                disabled={busy}
                accept={
                  ".txt,.srt,.vtt,.md,.pdf,.png,.jpg,.jpeg," +
                  ".wav,.mp3,.m4a,.ogg,.flac"
                }
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) save(file);
                }}
              />
            </label>
            <p>
              Audio up to 32 MiB. Text, subtitles, PDFs and screenshots up to 16
              MiB.
            </p>
            <h3>Pending ({rows.length})</h3>
            {rows.map((item) => (
              <article key={item.id}>
                <button
                  className="coast-sheet-row"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const file = await store.file(item.id);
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
                  <span>
                    {item.title}
                    <small>
                      {item.kind} · {Math.ceil(item.size / 1024)} KiB
                      <br />
                      <Captured at={item.at} />
                    </small>
                  </span>
                </button>
                <button
                  disabled={busy}
                  aria-label={"Remove " + item.title}
                  onClick={() => void run(() => store.remove(item.id))}
                >
                  Remove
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
