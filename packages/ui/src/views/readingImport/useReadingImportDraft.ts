import { useEffect, useRef, useState } from "react";
import { ReadingRepository } from "../../lib/readingRepository";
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

export function useReadingImportDraft({
  lang,
  repository,
  onClose,
  onAdded,
  initialAudio,
  pasteFirst,
  origin,
  draftId,
}: {
  lang: string;
  repository: ReadingRepository;
  onClose(): void;
  onAdded(id: string): void;
  initialAudio: File | undefined;
  pasteFirst: boolean;
  origin: ReadingDocument["origin"];
  draftId: string | undefined;
}) {
  const legacyKey =
    `account:${repository.scope}:import-draft` +
    (draftId ? ":" + encodeURIComponent(draftId) : "");
  const draftPrefix = `account:${repository.scope}:imports:${lang}:`;
  const draftKey = useRef<string | null>(null);
  const [paste, setPaste] = useState(pasteFirst);
  const [passage, setPassage] = useState("");
  const [file, setText] = useState<File | null>(null),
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
  const clips = useRef<HTMLAudioElement | null>(null);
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
      .catch(() => {
        // Manual import remains available without alignment tools.
      });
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
    void repository.cache
      .put(draftKey.current!, next)
      .catch(() =>
        setError(
          "Could not save your correction on this device. " +
            "Keep this import open and retry.",
        ),
      );
  }
  return {
    files: {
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
    progress: { abort, error, setError, phase, busy, restoring },
    draftReview: {
      preview,
      resume,
      setResume,
      draft,
      discard,
      setDiscard,
      clips,
      count,
      correct,
    },
    discardDraft,
    add,
  };
}
