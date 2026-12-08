import LoadingLabel from "./LoadingLabel";
import { useEffect, useId, useRef, useState } from "react";
import { ReadingRepository } from "../lib/readingRepository";
import {
  parseReadingImport,
  validateReadingDocument,
  type ReadingDocument,
} from "../lib/reading";
import {
  READING_MODELS,
  canTranscribeReadingAudio,
  readingDefaultModel,
  readingModelDescription,
  extractReadingPdf,
  transcribeReadingAudio,
} from "../lib/readingImportMedia";
import {
  readingTools,
  startReadingAlignment,
  readingAlignmentStatus,
  resumeReadingAlignment,
} from "../lib/readingLocalTools";
import ReadingDialog from "./ReadingDialog";
import Icon, { type IconName } from "./Icon";

function ImportFile({
  label,
  icon,
  file,
  formats,
  accept,
  disabled,
  onChoose,
  onRemove,
}: {
  label: string;
  icon: IconName;
  file: File | null;
  formats: string;
  accept: string;
  disabled: boolean;
  onChoose(files: FileList | null): void;
  onRemove?: () => void;
}) {
  const description = useId();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="reading-import-row">
      <label className="reading-import-file">
        <Icon name={icon} size={21} />
        <span>
          <strong>{label}</strong>
          <small id={description}>{file?.name ?? formats}</small>
        </span>
        <span aria-hidden="true">{file ? "Change" : "Choose"}</span>
        <input
          ref={input}
          type="file"
          aria-label={label}
          aria-describedby={description}
          accept={accept}
          disabled={disabled}
          onChange={(event) => onChoose(event.target.files)}
        />
      </label>
      {file && onRemove && (
        <button
          type="button"
          className="reading-remove-attachment"
          aria-label={`Remove ${label.toLowerCase()}`}
          title={`Remove ${file.name}`}
          disabled={disabled}
          onClick={() => {
            if (input.current) input.current.value = "";
            onRemove();
            input.current?.focus({ preventScroll: true });
          }}
        >
          <Icon name="x" size={18} />
        </button>
      )}
    </div>
  );
}
interface SavedFile {
  name: string;
  type: string;
  bytes: ArrayBuffer;
}
interface Draft {
  text: SavedFile | null;
  audio: SavedFile | null;
  title: string;
  author: string;
  model: string;
  align: boolean;
  jobId?: string;
  document?: ReadingDocument;
}
const pack = async (file: File | null): Promise<SavedFile | null> =>
  file
    ? { name: file.name, type: file.type, bytes: await file.arrayBuffer() }
    : null;
const unpack = (file: SavedFile | null) =>
  file ? new File([file.bytes], file.name, { type: file.type }) : null;
export default function ReadingImport({
  lang,
  repository,
  onClose,
  onAdded,
  initialAudio,
  origin,
  draftId,
  heading = "Add a book",
}: {
  lang: string;
  repository: ReadingRepository;
  onClose: () => void;
  onAdded: (id: string) => void;
  /** Native captures keep their corrections separate from ordinary imports. */
  initialAudio?: File;
  origin?: ReadingDocument["origin"];
  draftId?: string;
  /** What the dialog calls itself. A device recording arrives here to be
   *  reviewed, so "Add a book" does not describe what the user just tapped. */
  heading?: string;
}) {
  const key =
    `account:${repository.scope}:import-draft` +
    (draftId ? ":" + encodeURIComponent(draftId) : "");
  const [text, setText] = useState<File | null>(null),
    [audio, setAudio] = useState<File | null>(initialAudio ?? null),
    [title, setTitle] = useState(""),
    [author, setAuthor] = useState(""),
    [error, setError] = useState(""),
    [phase, setPhase] = useState(""),
    [model, setModel] = useState(readingDefaultModel),
    [align, setAlign] = useState(false),
    [alignment, setAlignment] = useState(false),
    [draft, setDraft] = useState<Draft | null>(null),
    [discard, setDiscard] = useState<"none" | "confirm" | "saving">("none"),
    [restoring, setRestoring] = useState(true);
  const abort = useRef<AbortController | null>(null),
    busy = !!phase || discard === "saving";
  const changedFiles = useRef({ text: false, audio: false });
  const hasFile = !!(text || audio);
  const needsTranscript = !!audio && !text && !draft?.document;
  const needsTextFile = needsTranscript && !canTranscribeReadingAudio();
  useEffect(() => {
    let alive = true;
    changedFiles.current = { text: false, audio: false };
    setRestoring(true);
    void repository.cache
      .get<Draft | null>(key)
      .then((saved) => {
        if (alive && saved) {
          // A picker or drop can finish before IndexedDB reads the draft.
          const changed = changedFiles.current;
          if (!changed.text && !changed.audio) setDraft(saved);
          if (!changed.text) setText(unpack(saved.text));
          if (!changed.audio) setAudio(unpack(saved.audio));
          setTitle(saved.title);
          setAuthor(saved.author);
          setModel(
            READING_MODELS.some((m) => m.id === saved.model)
              ? saved.model
              : readingDefaultModel(),
          );
          setAlign(saved.align);
        }
      })
      .catch((e) => {
        if (alive) setError(String(e));
      })
      .finally(() => {
        if (alive) setRestoring(false);
      });
    void readingTools()
      .then((r) => {
        if (alive) setAlignment(r.alignment);
      })
      .catch(() => {});
    return () => {
      alive = false;
      abort.current?.abort();
    };
  }, [repository, key]);
  function choose(files: FileList | null) {
    if (busy || !files?.length) return;
    setError("");
    for (const f of Array.from(files)) {
      if (/\.(txt|md|srt|vtt|json|pdf)$/i.test(f.name)) {
        changedFiles.current.text = true;
        setText(f);
      } else if (/\.(mp3|m4a|mp4|ogg|wav|flac|aac|webm)$/i.test(f.name)) {
        changedFiles.current.audio = true;
        setAudio(f);
      } else {
        setError("Choose text, PDF, aligned JSON or an audio file.");
        continue;
      }
      setDraft(null);
      setDiscard("none");
    }
  }
  function removeFile(kind: "text" | "audio") {
    changedFiles.current[kind] = true;
    if (kind === "text") setText(null);
    else setAudio(null);
    setError("");
  }
  async function discardDraft() {
    if (busy || !draft) return;
    const controller = new AbortController();
    abort.current = controller;
    setDiscard("saving");
    setError("");
    try {
      await repository.cache.put(key, null);
      if (!controller.signal.aborted) onClose();
    } catch {
      setError("Could not discard this draft. Please try again.");
    } finally {
      setDiscard("none");
      abort.current = null;
    }
  }
  async function add() {
    if (busy || restoring) return;
    setError("");
    const controller = new AbortController();
    abort.current = controller;
    try {
      if (!text && !audio) throw Error("Choose a text or audio file.");
      if (text && text.size > 16 * 1024 * 1024)
        throw Error("Text file must be smaller than 16 MB.");
      if (audio && audio.size > 500 * 1024 * 1024)
        throw Error("Audio file must be smaller than 500 MB.");
      setPhase("Saving import files on this device…");
      let saved: Draft = draft ?? {
        text: await pack(text),
        audio: await pack(audio),
        title,
        author,
        model,
        align,
      };
      saved = { ...saved, title, author, model, align };
      await repository.cache.put(key, saved);
      setDraft(saved);
      let doc =
        saved.document ??
        (text
          ? /\.pdf$/i.test(text.name)
            ? await extractReadingPdf(text, lang, setPhase, controller.signal)
            : parseReadingImport(text.name, await text.text(), lang)
          : await transcribeReadingAudio(
              audio!,
              lang,
              model,
              setPhase,
              controller.signal,
            ));
      controller.signal.throwIfAborted();
      doc = {
        ...doc,
        ...(origin ? { origin } : {}),
        title: title.trim() || doc.title,
        author: author.trim() || doc.author,
      };
      if (!text && !saved.document) {
        // Generated text remains a local draft until the learner reviews it.
        const preview = { ...saved, document: doc };
        await repository.cache.put(key, preview);
        setDraft(preview);
        return;
      }
      if (align && audio && text) {
        const id = saved.jobId ?? crypto.randomUUID();
        saved = { ...saved, document: doc, jobId: id };
        await repository.cache.put(key, saved);
        setDraft(saved);
        setPhase("Starting local acoustic alignment…");
        let job =
          saved.jobId === draft?.jobId
            ? await resumeReadingAlignment(
                id,
                doc,
                audio,
                model.includes("large") ? "turbo" : model.split("-").pop()!,
                controller.signal,
              )
            : await startReadingAlignment(
                id,
                doc,
                audio,
                model.includes("large") ? "turbo" : model.split("-").pop()!,
              );
        while (job.state === "running") {
          controller.signal.throwIfAborted();
          setPhase(
            job.message +
              (job.progress === undefined ? "" : ` · ${job.progress}%`),
          );
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              controller.signal.removeEventListener("abort", cancel);
              resolve();
            }, 1500);
            const cancel = () => {
              clearTimeout(timer);
              reject(controller.signal.reason);
            };
            controller.signal.addEventListener("abort", cancel, { once: true });
          });
          job = await readingAlignmentStatus(id);
        }
        if (job.state === "failed") {
          saved = { ...saved, jobId: undefined };
          await repository.cache.put(key, saved);
          setDraft(saved);
          throw Error(job.message);
        }
        if (!job.result) throw Error("Alignment returned no result.");
        doc = { ...doc, sentences: job.result.sentences };
      }
      controller.signal.throwIfAborted();
      validateReadingDocument(doc);
      await repository.cache.put(key, { ...saved, document: doc });
      setPhase("Saving your reading library…");
      await repository.add(doc, audio ?? undefined);
      await repository.cache.put(key, null);
      if (!controller.signal.aborted) onAdded(doc.id);
    } catch (e) {
      setError(
        controller.signal.aborted
          ? "Import paused. Reopen Add a book to resume from your saved files."
          : e instanceof Error
            ? e.message
            : "Import failed. Your files are saved for retry.",
      );
    } finally {
      setPhase("");
      abort.current = null;
    }
  }
  return (
    <ReadingDialog
      title={heading}
      onClose={() => {
        abort.current?.abort();
        onClose();
      }}
    >
      {origin === "device-capture" && (
        <p>
          This transcript is saved locally unless transcript sync is enabled in
          Settings. Translations you enable and explicit study actions may send
          selected passages. Audio stays on this device until you choose Drive
          sync.
        </p>
      )}
      {draft && (
        <p className="reading-small">
          An unfinished import is saved on this device.{" "}
          {draft.jobId && align
            ? "Your saved alignment will be checked when you resume."
            : ""}
        </p>
      )}
      <div
        className="reading-drop"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          choose(e.dataTransfer.files);
        }}
      >
        <ImportFile
          label="Text or aligned transcript"
          icon="book"
          file={text}
          formats="TXT, Markdown, PDF, SRT, VTT or aligned JSON"
          accept=".txt,.md,.srt,.vtt,.json,.pdf"
          disabled={busy}
          onChoose={choose}
          onRemove={draft ? undefined : () => removeFile("text")}
        />
        <ImportFile
          label="Audiobook"
          icon="waveform"
          file={audio}
          formats="MP3, M4A, OGG, WAV or FLAC"
          accept="audio/*,.m4a,.flac"
          disabled={busy}
          onChoose={choose}
          onRemove={
            draft || initialAudio ? undefined : () => removeFile("audio")
          }
        />
      </div>
      {(hasFile || title || author) && (
        <>
          <label>
            Title
            <input
              value={title}
              disabled={busy || restoring}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Use the file’s title"
              maxLength={160}
            />
          </label>
          <label>
            Author
            <input
              value={author}
              disabled={busy || restoring}
              onChange={(e) => setAuthor(e.target.value)}
              placeholder="Optional"
              maxLength={160}
            />
          </label>
        </>
      )}
      {origin !== "device-capture" && (
        <details className="reading-import-storage">
          <summary>Storage and sync</summary>
          <p>
            Your text syncs to your Savi account. Audio stays on this device
            until you choose Drive sync.
          </p>
        </details>
      )}
      {needsTextFile && (
        <p role="status">
          This browser needs a text or subtitle file with your audiobook.
        </p>
      )}
      {((needsTranscript && !needsTextFile) || (text && audio && align)) && (
        <>
          <label>
            On-device model
            <select
              value={model}
              disabled={busy}
              onChange={(e) => setModel(e.target.value)}
            >
              {READING_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <p className="reading-small">{readingModelDescription()}</p>
        </>
      )}
      {text && audio && (alignment || align || draft?.align) && (
        <label className="reading-inline-label">
          <input
            type="checkbox"
            checked={align}
            disabled={busy}
            onChange={(e) => setAlign(e.target.checked)}
          />
          <span>Align audio to this text on my computer</span>
        </label>
      )}
      {text && audio && align && !alignment && (
        <small>Turn off alignment to import without your computer.</small>
      )}
      {!text && draft?.document && (
        <section aria-label="Transcript preview">
          <h3>Review transcript</h3>
          <p className="reading-small">
            Check each passage before saving. Your transcript stays on this
            device until you save it to your library.
          </p>
          {draft.document.sentences.map((sentence, index) => (
            <label key={index}>
              Passage {index + 1}
              {sentence.startMs === undefined
                ? ""
                : ` · ${(sentence.startMs / 1000).toFixed(1)}s`}
              <textarea
                value={sentence.text}
                disabled={busy}
                rows={2}
                maxLength={10000}
                onChange={(event) => {
                  const document = draft.document!;
                  const next = {
                    ...draft,
                    document: {
                      ...document,
                      sentences: document.sentences.map((s, n) =>
                        n === index ? { ...s, text: event.target.value } : s,
                      ),
                    },
                  };
                  setDraft(next);
                  void repository.cache
                    .put(key, next)
                    .catch(() =>
                      setError(
                        "Could not save your correction on this device. " +
                          "Keep this import open and retry.",
                      ),
                    );
                }}
              />
            </label>
          ))}
        </section>
      )}
      {error && (
        <p role="alert" className="reading-error">
          {error}
        </p>
      )}
      <p role="status">
        {restoring ? (
          <LoadingLabel>Restoring import…</LoadingLabel>
        ) : discard === "saving" ? (
          <LoadingLabel>Discarding draft…</LoadingLabel>
        ) : phase ? (
          <LoadingLabel>{phase}</LoadingLabel>
        ) : null}
      </p>
      {discard !== "none" ? (
        <div role="group" aria-label="Confirm discard">
          <p>Discard this unfinished import and its transcript edits?</p>
          <div className="reading-dictionary-actions">
            <button
              type="button"
              autoFocus
              className="reading-primary"
              disabled={busy}
              onClick={() => setDiscard("none")}
            >
              Keep draft
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void discardDraft()}
            >
              Discard draft and close
            </button>
          </div>
        </div>
      ) : (
        <div className="reading-dictionary-actions">
          <button
            className="reading-primary"
            disabled={!hasFile || busy || restoring || needsTextFile}
            onClick={() => void add()}
          >
            {busy ? (
              <LoadingLabel>Working…</LoadingLabel>
            ) : !text && draft?.document ? (
              "Save reviewed transcript"
            ) : !text && audio ? (
              "Transcribe and preview"
            ) : draft ? (
              "Resume import"
            ) : (
              "Add to my library"
            )}
          </button>
          {phase && (
            <button onClick={() => abort.current?.abort()}>Pause import</button>
          )}
          {draft && !busy && (
            <button type="button" onClick={() => setDiscard("confirm")}>
              Discard draft
            </button>
          )}
        </div>
      )}
    </ReadingDialog>
  );
}
