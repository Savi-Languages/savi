import { useEffect, useRef, useState } from "react";
import { ReadingRepository } from "../lib/readingRepository";
import {
  parseReadingImport,
  validateReadingDocument,
  type ReadingDocument,
} from "../lib/reading";
import {
  READING_MODELS,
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
  const legacyKey =
    `account:${repository.scope}:import-draft` +
    (draftId ? ":" + encodeURIComponent(draftId) : "");
  const draftPrefix = `account:${repository.scope}:imports:${lang}:`;
  const draftKey = useRef<string | null>(null);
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
    [restoring, setRestoring] = useState(true);
  const abort = useRef<AbortController | null>(null),
    busy = !!phase;
  useEffect(() => {
    let alive = true;
    async function recover() {
      if (!draftId) {
        // Enumerate small pointers so opening the dialog does not load every
        // saved audiobook from IndexedDB.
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
          draftKey.current = key;
          setDraft(saved);
          setText(unpack(saved.text));
          setAudio(unpack(saved.audio));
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
    if (busy || restoring || !files?.length) return;
    if (!draftId) draftKey.current = null;
    setDraft(null);
    setError("");
    for (const f of Array.from(files ?? [])) {
      if (/\.(txt|md|srt|vtt|json|pdf)$/i.test(f.name)) setText(f);
      else if (/\.(mp3|m4a|mp4|ogg|wav|flac|aac|webm)$/i.test(f.name))
        setAudio(f);
      else setError("Choose text, PDF, aligned JSON or an audio file.");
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
      const indexKey = key.startsWith(draftPrefix + "draft:")
        ? draftPrefix + "index:" + key.slice((draftPrefix + "draft:").length)
        : null;
      let saved: Draft = draft ?? {
        text: await pack(text),
        audio: await pack(audio),
        title,
        author,
        model,
        align,
      };
      saved = { ...saved, title, author, model, align };
      if (indexKey)
        await repository.cache.put(indexKey, { key, savedAt: Date.now() });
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
                repository.scope,
              )
            : await startReadingAlignment(
                id,
                doc,
                audio,
                model.includes("large") ? "turbo" : model.split("-").pop()!,
                controller.signal,
                repository.scope,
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
          job = await readingAlignmentStatus(
            id,
            controller.signal,
            repository.scope,
          );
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
      await repository.add(doc, audio ?? undefined);
      await repository.cache.put(key, null);
      if (indexKey) await repository.cache.delete?.(indexKey).catch(() => {});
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
      <p>
        {origin === "device-capture"
          ? "This transcript is saved locally unless transcript sync is " +
            "enabled in Settings. Translations you enable and explicit " +
            "study actions may send selected passages."
          : "Your text syncs to your Savi account."}{" "}
        Audio stays on this device until you choose Drive sync.
      </p>
      {draft && (
        <p className="reading-small">
          An unfinished import is saved on this device.{" "}
          {draft.jobId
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
        <label>
          Text or aligned transcript
          <input
            type="file"
            disabled={busy || restoring}
            accept=".txt,.md,.srt,.vtt,.json,.pdf"
            onChange={(e) => choose(e.target.files)}
          />
        </label>
        <small>
          {text?.name ?? "TXT, Markdown, PDF, SRT, VTT or aligned JSON"}
        </small>
        <label>
          Audiobook
          <input
            type="file"
            disabled={busy || restoring}
            accept="audio/*,.m4a,.flac"
            onChange={(e) => choose(e.target.files)}
          />
        </label>
        <small>{audio?.name ?? "MP3, M4A, OGG, WAV or FLAC"}</small>
      </div>
      <label>
        Title
        <input
          value={title}
          disabled={busy}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Use the file’s title"
          maxLength={160}
        />
      </label>
      <label>
        Author
        <input
          value={author}
          disabled={busy}
          onChange={(e) => setAuthor(e.target.value)}
          placeholder="Optional"
          maxLength={160}
        />
      </label>
      {audio && (!text || align) && (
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
      {text && audio && (
        <label className="reading-inline-label">
          <input
            type="checkbox"
            checked={align}
            disabled={busy || !alignment}
            onChange={(e) => setAlign(e.target.checked)}
          />
          Align audio to this text on my computer
          {!alignment && (
            <small>
              Requires Savi desktop with the optional local alignment runtime.
              You can still import and listen without timed highlighting.
            </small>
          )}
        </label>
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
                  const key = draftKey.current;
                  if (!key) return;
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
      <p role="status">{restoring ? "Restoring import…" : phase}</p>
      <div className="reading-dictionary-actions">
        <button
          className="reading-primary"
          disabled={busy || restoring}
          onClick={() => void add()}
        >
          {busy
            ? "Working…"
            : !text && draft?.document
              ? "Save reviewed transcript"
              : !text && audio
                ? "Transcribe and preview"
                : draft
                  ? "Resume import"
                  : "Add to my library"}
        </button>
        {busy && (
          <button onClick={() => abort.current?.abort()}>Pause import</button>
        )}
      </div>
    </ReadingDialog>
  );
}
