import SpeechModelChoices from "./SpeechModelChoices";
import { RecordingPreview, type PreviewHandle } from "./TranscriptClip";
import { readingSample } from "../lib/readingSample";
import "./bookImport.css";
import LoadingLabel from "./LoadingLabel";
import { useEffect, useId, useRef, useState } from "react";
import {
  ReadingRepository,
  readingAccountScope,
} from "../lib/readingRepository";
import {
  parseReadingImport,
  validateReadingDocument,
  type ReadingDocument,
} from "../lib/reading";
import {
  READING_MODELS,
  canTranscribeReadingAudio,
  readingDefaultModel,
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
          <strong>
            {file
              ? label
              : icon === "file"
                ? "Choose text or transcript"
                : "Choose audiobook"}
          </strong>
          <small id={description}>{file?.name ?? formats}</small>
        </span>
        <span aria-hidden="true">
          {file ? "Change" : <Icon name="chevronRight" size={16} />}
        </span>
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
interface SavedDraftLocation {
  key: string;
  savedAt: number;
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
  initialText,
  inboxId,
  pasteFirst = false,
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
  initialText?: File;
  inboxId?: string;
  pasteFirst?: boolean;
  origin?: ReadingDocument["origin"];
  draftId?: string;
  /** What the dialog calls itself. A device recording arrives here to be
   *  reviewed, so "Add a book" does not describe what the user just tapped. */
  heading?: string;
}) {
  const legacyKey =
    `account:${repository.scope}:import-draft` +
    (draftId ? ":" + encodeURIComponent(draftId) : "");
  const draftPrefix = `account:${repository.scope}:imports:${lang}:`;
  const draftKey = useRef<string | null>(null);
  const [paste, setPaste] = useState(pasteFirst);
  const [passage, setPassage] = useState("");
  const [file, setText] = useState<File | null>(initialText ?? null),
    [audio, setAudio] = useState<File | null>(initialAudio ?? null),
    [title, setTitle] = useState(""),
    [author, setAuthor] = useState(""),
    [error, setError] = useState(""),
    [phase, setPhase] = useState(""),
    [modelsOpen, showModels] = useState(false),
    [model, setModel] = useState(readingDefaultModel),
    [align, setAlign] = useState(false),
    [alignment, setAlignment] = useState(false),
    [draft, setDraft] = useState<Draft | null>(null),
    [discard, setDiscard] = useState<"none" | "confirm" | "saving">("none"),
    [restoring, setRestoring] = useState(true);
  const abort = useRef<AbortController | null>(null),
    busy = !!phase || discard === "saving";
  const changedFiles = useRef({ text: false, audio: false });
  const text = paste
    ? passage.trim()
      ? new File([passage.trim()], "Passage.txt", { type: "text/plain" })
      : null
    : file;
  const hasFile = !!(text || audio);
  const [resume, setResume] = useState(false);
  const preview = !text && !resume && draft?.document;
  const count = draft?.document?.sentences.length ?? 0;
  const clips = useRef<PreviewHandle>(null);
  const [playingRow, setPlayingRow] = useState<number | null>(null);
  const needsTranscript = !!audio && !text && !draft?.document;
  const needsTextFile = needsTranscript && !canTranscribeReadingAudio();
  useEffect(() => {
    let alive = true;
    changedFiles.current = { text: false, audio: false };
    setRestoring(true);
    draftKey.current = null;
    async function recover() {
      if (!draftId) {
        const locations = await repository.cache.all<SavedDraftLocation>(
          draftPrefix + "index:",
        );
        locations.sort((a, b) => b.savedAt - a.savedAt);
        for (const { key } of locations) {
          const saved = await repository.cache.get<Draft | null>(key);
          if (saved) return { key, saved };
        }
      }
      return {
        key: legacyKey,
        saved: await repository.cache.get<Draft | null>(legacyKey),
      };
    }
    void recover()
      .then(({ key, saved }) => {
        if (alive && saved) {
          // A picker or drop can finish before IndexedDB reads the draft.
          const changed = changedFiles.current;
          if (!changed.text && !changed.audio) {
            draftKey.current = key;
            setDraft(saved);
            setResume(!!saved.document && !saved.text && !initialAudio);
            setPaste(false);
          }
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
  }, [repository, draftId, draftPrefix, legacyKey]);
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
      if (!draftId) draftKey.current = null;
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
  function indexFor(key: string) {
    const prefix = draftPrefix + "draft:";
    return key.startsWith(prefix)
      ? draftPrefix + "index:" + key.slice(prefix.length)
      : undefined;
  }
  async function clearDraft(key: string) {
    // Clear the payload first so a stale pointer cannot reopen it.
    await repository.cache.put(key, null);
    const index = indexFor(key);
    if (index) await repository.cache.delete?.(index).catch(() => {});
  }
  async function discardDraft() {
    if (busy || !draft) return;
    const controller = new AbortController();
    abort.current = controller;
    setDiscard("saving");
    setError("");
    try {
      if (draftKey.current) await clearDraft(draftKey.current);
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
      const key = (draftKey.current ??= draftId
        ? legacyKey
        : draftPrefix + "draft:" + crypto.randomUUID());
      const index = indexFor(key);
      if (index)
        await repository.cache.put(index, { key, savedAt: Date.now() });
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
      controller.signal.throwIfAborted();
      if (!text && !saved.document) setPhase("Preparing audio…");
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
        ...(inboxId ? { id: inboxId } : {}),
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
      saved = { ...saved, document: doc };
      await repository.cache.put(key, saved);
      setDraft(saved);
      setPhase("Saving your reading library…");
      if (inboxId && readingAccountScope() !== repository.scope)
        throw Error("Account changed. Reopen your inbox.");
      await repository.add(doc, audio ?? undefined);
      await clearDraft(key);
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
  if (phase && needsTranscript) {
    const percent = phase.match(/(\d+(?:\.\d+)?)\s*%/);
    return (
      <ReadingDialog
        page
        title={heading}
        heading="Preparing files"
        onClose={() => abort.current?.abort()}
      >
        <section className="coast-preparing">
          <div>
            <strong>{title || audio?.name}</strong>
            <progress
              aria-label="Import progress"
              max={100}
              value={percent ? Number(percent[1]) : undefined}
            />
            <p role="status">{phase}</p>
          </div>
          <p>Check the transcript before saving it to your library.</p>
          <button onClick={() => abort.current?.abort()}>
            <Icon name="pause" size={16} /> Pause import
          </button>
        </section>
      </ReadingDialog>
    );
  }
  const metadata = (
    <>
      {(hasFile || title || author) && (
        <>
          <label className="import-metadata">
            Title
            <input
              value={title}
              disabled={busy || restoring}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Use the file title"
              maxLength={160}
            />
          </label>
          <label className="import-metadata">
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
    </>
  );
  return (
    <ReadingDialog
      page={!initialAudio || !!preview}
      heading={preview ? "Check the transcript" : undefined}
      title={paste ? "Paste text" : heading}
      onClose={() => {
        abort.current?.abort();
        onClose();
      }}
    >
      {resume && draft?.document && (
        <ReadingDialog
          title="Unfinished import"
          onClose={onClose}
          footer={
            <div className="coast-draft-actions">
              <button
                className="coast-sheet-done"
                onClick={() => setResume(false)}
              >
                <Icon name="play" size={16} />
                Resume import
              </button>
              <button
                onClick={() => {
                  setResume(false);
                  setDiscard("confirm");
                }}
              >
                Discard draft
              </button>
            </div>
          }
        >
          <div className="coast-draft">
            <strong>{title || draft.document.title}</strong>
            <p>{audio?.name}</p>
            <progress aria-label="Transcript ready" value={1} />
            <p>
              100% complete · {count} {count === 1 ? "passage" : "passages"}
            </p>
            <p>You can leave this draft and return from Add to Soak.</p>
          </div>
        </ReadingDialog>
      )}
      {origin === "device-capture" && (
        <p>
          This transcript is saved locally unless transcript sync is enabled in
          Settings. Translations you enable and explicit study actions may send
          selected passages. Audio stays on this device until you choose Drive
          sync.
        </p>
      )}
      {!preview && (
        <>
          {draft && (
            <p className="reading-small">
              An unfinished import is saved on this device.{" "}
              {draft.jobId && align
                ? "Your saved alignment will be checked when you resume."
                : ""}
            </p>
          )}
          {!initialAudio && (
            <div
              className="import-modes"
              role="group"
              aria-label="Import method"
            >
              <button
                disabled={busy || restoring || !!draft}
                aria-pressed={!paste}
                onClick={() => {
                  setPaste(false);
                  setError("");
                }}
              >
                Files
              </button>
              <button
                disabled={busy || restoring || !!draft || !!audio}
                aria-pressed={paste}
                onClick={() => {
                  setPaste(true);
                  setError("");
                }}
              >
                Paste
              </button>
            </div>
          )}
          {paste ? (
            <label>
              Passage
              <textarea
                disabled={busy || restoring || !!draft}
                className="coast-paste"
                value={passage}
                onChange={(e) => {
                  changedFiles.current.text = true;
                  setPassage(e.target.value);
                }}
              />
            </label>
          ) : (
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
                icon="file"
                file={text}
                formats="TXT, Markdown, PDF, SRT, VTT or JSON · up to 16 MB"
                accept=".txt,.md,.srt,.vtt,.json,.pdf"
                disabled={busy}
                onChoose={choose}
                onRemove={draft ? undefined : () => removeFile("text")}
              />
              <ImportFile
                label="Audiobook"
                icon="headphones"
                file={audio}
                formats="MP3, M4A, OGG, WAV, FLAC · 500 MB"
                accept="audio/*,.m4a,.flac"
                disabled={busy}
                onChoose={choose}
                onRemove={
                  draft || initialAudio ? undefined : () => removeFile("audio")
                }
              />
            </div>
          )}
          {!initialAudio &&
            lang === "ja" &&
            !draft &&
            !text &&
            !audio &&
            !passage && (
              <button
                className="import-sample"
                disabled={busy || restoring}
                onClick={() => {
                  const sample = readingSample();
                  const sampleText = sample.sentences
                    .map((s) => s.text)
                    .join("\n");
                  if (paste) setPassage(sampleText);
                  else
                    setText(
                      new File([sampleText], sample.title + ".txt", {
                        type: "text/plain",
                      }),
                    );
                  if (!title) setTitle(sample.title);
                  if (!author) setAuthor(sample.author ?? "");
                }}
              >
                Use Japanese sample
              </button>
            )}
          {metadata}
          {needsTextFile && (
            <p role="status">
              This browser needs a text or subtitle file with your audiobook.
            </p>
          )}
          {((needsTranscript && !needsTextFile) ||
            (text && audio && align)) && (
            <>
              <button
                className="coast-sheet-row"
                type="button"
                disabled={busy}
                onClick={() => showModels(true)}
              >
                <span>
                  Speech models
                  <small>
                    {READING_MODELS.find((m) => m.id === model)?.label}
                  </small>
                </span>
              </button>
              {modelsOpen && (
                <ReadingDialog
                  title="Speech models"
                  page
                  onClose={() => showModels(false)}
                  footer={
                    <button
                      type="button"
                      className="coast-sheet-done"
                      onClick={() => showModels(false)}
                    >
                      Return to audiobook
                    </button>
                  }
                >
                  <p>Choose the model for this transcript.</p>
                  <SpeechModelChoices model={model} onChange={setModel} />
                </ReadingDialog>
              )}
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
        </>
      )}
      {preview && draft?.document && (
        <section className="coast-transcript" aria-label="Transcript preview">
          <p>
            {title || draft.document.title} · {count}{" "}
            {count === 1 ? "passage" : "passages"}
          </p>
          <p>Edits stay in the local draft until you save.</p>
          {audio && !busy && discard === "none" && (
            <RecordingPreview
              key={legacyKey}
              ref={clips}
              file={audio}
              onRow={setPlayingRow}
            />
          )}
          {draft.document.sentences.map((sentence, index) => (
            <div key={index}>
              <label>
                Passage {index + 1}
                <textarea
                  aria-label={
                    `Passage ${index + 1}` +
                    (sentence.startMs === undefined
                      ? ""
                      : ` · ${(sentence.startMs / 1000).toFixed(1)}s`)
                  }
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
                      .put(draftKey.current!, next)
                      .catch(() =>
                        setError(
                          "Could not save your correction on this device. " +
                            "Keep this import open and retry.",
                        ),
                      );
                  }}
                />
              </label>
              {audio && sentence.startMs !== undefined && (
                <button
                  type="button"
                  aria-label={
                    (playingRow === index + 1 ? "Pause" : "Play") +
                    " passage " +
                    (index + 1)
                  }
                  disabled={busy || discard !== "none"}
                  onClick={() =>
                    clips.current?.passage({
                      row: index + 1,
                      start: sentence.startMs!,
                      end:
                        sentence.endMs ??
                        draft.document?.sentences[index + 1]?.startMs,
                    })
                  }
                >
                  <Icon
                    name={playingRow === index + 1 ? "pause" : "play"}
                    size={16}
                  />
                </button>
              )}
            </div>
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
        <div
          className={
            preview ? "coast-transcript-actions" : "reading-dictionary-actions"
          }
        >
          <button
            aria-label={preview ? "Save reviewed transcript" : undefined}
            className="reading-primary"
            disabled={
              !hasFile || busy || restoring || needsTextFile || (paste && !text)
            }
            onClick={() => void add()}
          >
            {busy ? (
              <LoadingLabel>Working…</LoadingLabel>
            ) : !text && draft?.document ? (
              <>
                <Icon name="check" size={18} />
                Save to library
              </>
            ) : !text && audio ? (
              "Transcribe and preview"
            ) : paste && !draft ? (
              "Add to library"
            ) : draft ? (
              "Resume import"
            ) : (
              "Add to my library"
            )}
          </button>
          {preview && !busy && (
            <button onClick={onClose}>Save for later</button>
          )}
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
      {preview && (
        <details>
          <summary>Book details</summary>
          {metadata}
        </details>
      )}
      {origin !== "device-capture" && (
        <details open={!preview} className="reading-import-storage">
          <summary>Storage and sync</summary>
          <p>
            Your text syncs to your Soak account. Audio stays on this device
            until you choose Drive sync.
          </p>
        </details>
      )}
    </ReadingDialog>
  );
}
