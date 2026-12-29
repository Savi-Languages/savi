import { useReadingImportDraft } from "./readingImport/useReadingImportDraft";
import { ImportFile } from "./readingImport/ImportFile";
import { ImportTranscript } from "./readingImport/ImportTranscript";
import PreferenceSwitch from "./PreferenceSwitch";
import SpeechModelChoices from "./SpeechModelChoices";

import { readingSample } from "../lib/readingSample";
import "./bookImport.css";
import LoadingLabel from "./LoadingLabel";

import { ReadingRepository } from "../lib/readingRepository";
import { type ReadingDocument } from "../lib/reading";
import { READING_MODELS } from "../lib/readingImportMedia";

import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";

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
  const {
    files,
    metadata: metadataState,
    speech,
    progress,
    draftReview,
    closeImport,
    discardDraft,
    add,
  } = useReadingImportDraft({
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
  });
  const {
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
  } = files;
  const { title, setTitle, author, setAuthor } = metadataState;
  const {
    modelsOpen,
    model,
    showModels,
    setModel,
    alignment,
    align,
    setAlign,
    needsTextFile,
    needsTranscript,
  } = speech;
  const {
    abort,
    error,
    setError,
    phase,
    busy,
    restoring,
    closing,
    savingLibrary,
  } = progress;
  const {
    preview,
    resume,
    setResume,
    draft,
    discard,
    setDiscard,
    legacyKey,
    count,
    correct,
  } = draftReview;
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
  const metadata =
    hasFile || title || author ? (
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
    ) : null;
  return (
    <ReadingDialog
      page={!initialAudio || !!preview}
      heading={preview ? "Check the transcript" : undefined}
      title={paste ? "Paste text" : heading}
      onClose={() => void closeImport()}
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
          {!initialAudio && !inboxId && (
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
                shared={sharedText}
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
                shared={sharedAudio}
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
            <PreferenceSwitch
              className="reading-inline-label"
              checked={align}
              onChange={setAlign}
              role="checkbox"
              inputFirst
              disabled={busy}
            >
              <span>Align audio to this text on my computer</span>
            </PreferenceSwitch>
          )}
          {text && audio && align && !alignment && (
            <small>Turn off alignment to import without your computer.</small>
          )}
        </>
      )}
      {preview && draft?.document && (
        <ImportTranscript
          key={legacyKey}
          title={title}
          document={draft.document}
          count={count}
          audio={audio}
          busy={busy || discard !== "none"}
          correct={correct}
        />
      )}
      {error && (
        <p role="alert" className="reading-error">
          {error}
        </p>
      )}
      <p role="status">
        {closing ? (
          <LoadingLabel>Saving corrections…</LoadingLabel>
        ) : restoring ? (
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
            <button onClick={() => void closeImport()}>Save for later</button>
          )}
          {phase && phase !== savingLibrary && (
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
