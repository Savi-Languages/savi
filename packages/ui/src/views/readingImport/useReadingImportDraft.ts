import { useEffect, useRef, useState } from "react";
import {
  readingAccountScope,
  type ReadingRepository,
} from "../../lib/readingRepository";
import {
  parseReadingImport,
  validateReadingDocument,
  type ReadingDocument,
} from "../../lib/reading";
import {
  READING_MODELS,
  canTranscribeReadingAudio,
  readingDefaultModel,
  extractReadingPdf,
  transcribeReadingAudio,
} from "../../lib/readingImportMedia";
import {
  readingTools,
  startReadingAlignment,
  readingAlignmentStatus,
  resumeReadingAlignment,
} from "../../lib/readingLocalTools";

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

async function sameInboxFile(source: File, saved: SavedFile | null) {
  if (!saved || source.size !== saved.bytes.byteLength) return false;
  const previous = new Uint8Array(saved.bytes);
  const current = new Uint8Array(await source.arrayBuffer());
  for (let i = 0; i < current.length; i++) {
    if (current[i] !== previous[i]) return false;
  }
  return true;
}
const correctionError =
  "Could not save your correction on this device. " +
  "Keep this import open and retry.";
const savingLibrary = "Saving your reading library…";

export function useReadingImportDraft({
  lang,
  repository,
  onClose,
  onAdded,
  initialAudio,
  initialText,
  inboxId,
  pasteFirst,
  origin,
  draftId,
}: {
  lang: string;
  repository: ReadingRepository;
  onClose(): void;
  onAdded(id: string): void;
  initialAudio: File | undefined;
  initialText?: File;
  inboxId?: string;
  pasteFirst: boolean;
  origin: ReadingDocument["origin"];
  draftId: string | undefined;
}) {
  const legacyKey =
    `account:${repository.scope}:import-draft` +
    (draftId ? ":" + encodeURIComponent(draftId) : "");
  const draftPrefix = `account:${repository.scope}:imports:${lang}:`;
  const draftKey = useRef<string | null>(null);
  const sharedText = !!inboxId && !!initialText;
  const sharedAudio = !!inboxId && !!initialAudio;
  const [paste, setPaste] = useState(pasteFirst && !inboxId);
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
    [closing, setClosing] = useState(false),
    [discard, setDiscard] = useState<"none" | "confirm" | "saving">("none"),
    [restoring, setRestoring] = useState(true);
  const abort = useRef<AbortController | null>(null),
    busy = !!phase || discard === "saving" || closing;
  const correction = useRef<Draft | null>(null);
  const writing = useRef<Promise<boolean> | null>(null);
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
      const saved = await repository.cache.get<Draft | null>(legacyKey);
      // Older versions allowed replacing a file without changing its inbox ID.
      if (
        inboxId &&
        saved &&
        ((initialText && !(await sameInboxFile(initialText, saved.text))) ||
          (initialAudio && !(await sameInboxFile(initialAudio, saved.audio))))
      ) {
        throw Error(
          "This draft used different content. " +
            "Check the shared file before importing.",
        );
      }
      return { key: legacyKey, saved };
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
        if (alive) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (alive) setRestoring(false);
      });
    void readingTools()
      .then((r) => {
        if (alive) setAlignment(r.alignment);
      })
      .catch(() => {
        // Manual import remains available without alignment tools.
      });
    return () => {
      alive = false;
      abort.current?.abort();
    };
  }, [
    repository,
    draftId,
    draftPrefix,
    legacyKey,
    inboxId,
    initialText,
    initialAudio,
  ]);
  function choose(files: FileList | null) {
    if (busy || !files?.length) return;
    setError("");
    for (const f of Array.from(files)) {
      if (/\.(txt|md|srt|vtt|json|pdf)$/i.test(f.name)) {
        if (sharedText) {
          setError(
            "Keep the shared text here. " +
              "Start another import for different text.",
          );
          continue;
        }
        changedFiles.current.text = true;
        setText(f);
      } else if (/\.(mp3|m4a|mp4|ogg|wav|flac|aac|webm)$/i.test(f.name)) {
        if (sharedAudio) {
          setError(
            "Keep the shared audio here. " +
              "Start another import for different audio.",
          );
          continue;
        }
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
  // A draft includes the audio file. Keep only the newest pending edit while
  // one write is in flight, and finish it before closing or deleting the draft.
  function saveCorrections() {
    if (writing.current) return writing.current;
    const key = draftKey.current!;
    const write = async () => {
      while (correction.current) {
        const next = correction.current;
        try {
          await repository.cache.put(key, next);
        } catch {
          if (next !== correction.current) continue;
          setError(correctionError);
          return false;
        }
        if (next === correction.current) correction.current = null;
      }
      setError((message) => (message === correctionError ? "" : message));
      return true;
    };
    writing.current = write().finally(() => {
      writing.current = null;
    });
    return writing.current;
  }
  async function closeImport() {
    if (closing || discard === "saving") return;
    abort.current?.abort();
    if (
      preview &&
      draft &&
      !phase &&
      (draft.title !== title || draft.author !== author)
    )
      correction.current = { ...draft, title, author };
    if (correction.current) {
      setClosing(true);
      const saved = await saveCorrections();
      setClosing(false);
      if (!saved) return;
    }
    onClose();
  }
  async function clearDraft(key: string) {
    // Clear the payload first so a stale pointer cannot reopen it.
    await repository.cache.put(key, null);
    const index = indexFor(key);
    if (index)
      await repository.cache.delete?.(index).catch(() => {
        // A stale lookup key is harmless after deleting the draft.
      });
  }
  async function discardDraft() {
    if (busy || !draft) return;
    const controller = new AbortController();
    abort.current = controller;
    setDiscard("saving");
    setError("");
    try {
      await writing.current;
      controller.signal.throwIfAborted();
      if (draftKey.current) await clearDraft(draftKey.current);
      correction.current = null;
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
      await writing.current;
      controller.signal.throwIfAborted();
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
      correction.current = null;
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
        controller.signal.throwIfAborted();
        setDraft(preview);
        return;
      }
      if (align && audio && text) {
        const id = saved.jobId ?? crypto.randomUUID();
        saved = { ...saved, document: doc, jobId: id };
        await repository.cache.put(key, saved);
        controller.signal.throwIfAborted();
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
      controller.signal.throwIfAborted();
      setDraft(saved);
      setPhase(savingLibrary);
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
  function correct(index: number, value: string) {
    if (!draft?.document) return;
    const document = draft.document;
    const next = {
      ...draft,
      document: {
        ...document,
        sentences: document.sentences.map((s, n) =>
          n === index ? { ...s, text: value } : s,
        ),
      },
    };
    setDraft(next);
    correction.current = next;
    void saveCorrections();
  }
  return {
    closeImport,
    files: {
      sharedText,
      sharedAudio,
      paste,
      setPaste,
      passage,
      setPassage,
      text,
      audio,
      hasFile,
      changedFiles,
      choose,
      removeFile,
      setText,
    },
    metadata: { title, setTitle, author, setAuthor },
    speech: {
      modelsOpen,
      model,
      showModels,
      setModel,
      alignment,
      align,
      setAlign,
      needsTextFile,
      needsTranscript,
    },
    progress: {
      abort,
      error,
      setError,
      phase,
      busy,
      restoring,
      closing,
      savingLibrary,
    },
    draftReview: {
      preview,
      resume,
      setResume,
      draft,
      discard,
      setDiscard,
      legacyKey,
      count,
      correct,
    },
    discardDraft,
    add,
  };
}
