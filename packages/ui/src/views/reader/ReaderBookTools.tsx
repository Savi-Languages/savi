import type { ReadingDocument, ReadingRecord } from "../../lib/reading";
import type { ReadingRepository } from "../../lib/readingRepository";
import type { ReadingPreferences } from "../../lib/readingPreferences";
import { canChooseDestination } from "../../lib/fileExport";
import { navigate } from "../../lib/navigation";
import BookAudio from "../BookAudio";
import BookDetails from "../BookDetails";
import Icon from "../Icon";
import ReadingCredits from "../ReadingCredits";
import ReadingDialog from "../ReadingDialog";
import ReadingEpisodeNext from "../ReadingEpisodeNext";
import ReadingExport from "../ReadingExport";
import ReaderStudySettings from "../ReaderStudySettings";
import { ToolRow } from "../ToolRow";
import { ReaderBookAudioSettings } from "./ReaderBookAudioSettings";
import { RetryWordDetails } from "./RetryWordDetails";
import { formatReaderTime as time, type ChangeProgress } from "./readerActions";
import type { ReaderAudio } from "./useReaderAudio";
import type { ReaderExports } from "./useReaderExports";

export function ReaderBookTools({
  doc,
  record,
  repository,
  options,
  closeOptions,
  openSettings,
  openContents,
  studySentence,
  openPlaybackTools,
  tool,
  setTool,
  audioSource,
  exportControls,
  location,
  knownPercent,
  duration,
  notice,
  error,
  prefs,
  preferences,
  evidenceError,
  retryEvidence,
  changeProgress,
  listenToBook,
  archiveBook,
  flush,
}: {
  doc: ReadingDocument;
  record: ReadingRecord;
  repository: ReadingRepository;
  options: boolean;
  closeOptions: () => void;
  openSettings: () => void;
  openContents: () => void;
  studySentence: () => void;
  openPlaybackTools: () => void;
  tool: string | null;
  setTool: (tool: string | null) => void;
  audioSource: ReaderAudio;
  exportControls: ReaderExports;
  location: number;
  knownPercent: number | null;
  duration: number;
  notice: string;
  error: string;
  prefs: ReadingPreferences;
  preferences: (patch: Partial<ReadingPreferences>) => void;
  evidenceError: string;
  retryEvidence: () => void;
  changeProgress: ChangeProgress;
  listenToBook: () => void;
  archiveBook: () => void;
  flush: () => Promise<unknown>;
}) {
  const {
    url: audioUrl,
    status: audioStatus,
    syncing,
    syncEnabled,
    replace,
    removeLocalAudio,
    restoreAudio,
    cloudAudio,
  } = audioSource;
  const {
    prepared,
    setPrepared,
    exportFault,
    exporting,
    exported,
    exportText,
    resetExport,
  } = exportControls;
  function openTool(name: string) {
    closeOptions();
    setTool(name);
  }
  return (
    <>
      {options && (
        <ReadingDialog
          surface="tools"
          title="Book options"
          heading="Reading tools"
          onClose={() => closeOptions()}
        >
          <div className="coast-tools reader-menu">
            <div className="reader-shortcuts">
              <ToolRow
                title="Text and reading aids"
                label="Reader settings"
                icon="sliders"
                select={openSettings}
              />
              <ToolRow
                title="Find in book"
                label="Book contents"
                icon="search"
                select={openContents}
              />
            </div>
            <ToolRow
              title="Study this sentence"
              icon="globe"
              select={studySentence}
            />
            {audioUrl && (
              <ToolRow
                title="Playback and sleep timer"
                icon="clock"
                select={openPlaybackTools}
              />
            )}
            <h3>This book</h3>
            <ToolRow
              title="Audiobook"
              icon="headphones"
              select={() => openTool("Audiobook")}
            />
            <ToolRow
              title="Book details"
              icon="book"
              select={() => openTool("Book details")}
            />
            <ToolRow
              title="Export text"
              icon="download"
              select={() => {
                resetExport();
                openTool("Export a reading");
              }}
            />
            <ToolRow
              title={
                record.progress.finished ? "Mark as reading" : "Finish reading"
              }
              icon="check"
              select={() => openTool("Reading progress")}
            />
            <h3>Study</h3>
            <ToolRow
              title="Study preferences"
              icon="settings"
              select={() => openTool("Study preferences")}
            />
            <ToolRow
              title="Dictionary and reading credits"
              icon="copies"
              select={() => openTool("Dictionary and reading credits")}
            />
          </div>
        </ReadingDialog>
      )}
      {tool === "Export a reading" && (
        <ReadingExport
          record={record}
          repository={repository}
          onClose={() => setTool(null)}
          onReady={(file) => {
            setPrepared(file);
            setTool("Export text");
          }}
        />
      )}
      {tool && tool !== "Export a reading" && (
        <ReadingDialog
          surface="tools"
          title={tool === "Export text" ? "Save or share" : tool}
          footer={
            tool === "Reading progress" ? (
              <button
                className="coast-sheet-done"
                onClick={() => {
                  changeProgress(
                    {
                      finished: !record.progress.finished,
                      sentence: record.progress.finished
                        ? location
                        : doc.sentences.length - 1,
                    },
                    true,
                  );
                  setTool(null);
                }}
              >
                <Icon name="check" size={18} />
                {record.progress.finished
                  ? "Mark as reading"
                  : doc.source
                    ? "Mark as finished"
                    : "Mark book as finished"}
              </button>
            ) : tool === "Audiobook" && audioUrl ? (
              <button
                className="coast-sheet-done"
                onClick={() => {
                  setTool(null);
                  listenToBook();
                }}
              >
                <Icon name="headphones" size={20} />
                Listen
              </button>
            ) : tool === "Export text" ? (
              <button
                className="coast-sheet-done file-cancel"
                onClick={() => {
                  setPrepared(undefined);
                  setTool(null);
                }}
              >
                {exported ? "Done" : "Cancel"}
              </button>
            ) : undefined
          }
          page={tool === "Book details"}
          heading={
            tool === "Book details"
              ? ""
              : tool === "Audiobook"
                ? "Book audio"
                : tool === "Dictionary and reading credits"
                  ? "Reading credits"
                  : tool === "Reading progress"
                    ? record.progress.finished
                      ? "Continue reading"
                      : "Finish reading"
                    : undefined
          }
          onClose={() => {
            setPrepared(undefined);
            setTool(
              tool === "Export text" && !exported ? "Export a reading" : null,
            );
          }}
        >
          <div className="coast-tools reading-settings">
            {tool === "Export text" ? (
              exportFault ? (
                <p role="alert">{exportFault}</p>
              ) : (
                exported && <p role="status">Reading export prepared.</p>
              )
            ) : (
              (error || notice) && <p role="status">{error || notice}</p>
            )}
            {tool === "Book details" && (
              <BookDetails
                record={record}
                index={location}
                known={knownPercent}
                audio={!!audioUrl}
                duration={duration ? time(duration) : ""}
                open={openTool}
                close={() => setTool(null)}
                archive={archiveBook}
              />
            )}
            {tool === "Audiobook" &&
              (doc.source ? (
                <ReaderBookAudioSettings
                  source={doc.source}
                  progress={record.progress}
                  audioSource={audioSource}
                />
              ) : (
                <BookAudio
                  resolving={audioStatus === null}
                  record={record}
                  audio={!!audioUrl}
                  replace={replace}
                  remove={removeLocalAudio}
                  restore={restoreAudio}
                  sync={cloudAudio}
                  enabled={syncEnabled}
                  busy={syncing || audioStatus === null}
                />
              ))}
            {tool === "Dictionary and reading credits" && <ReadingCredits />}
            {tool === "Study preferences" && (
              <div className="reader-study-prefs">
                <ReaderStudySettings prefs={prefs} update={preferences} sheet />
                <aside>
                  <Icon name="privacy" size={18} />
                  <div>
                    Translating a selection sends that passage to the provider,
                    even when transcript sync is off.
                    <button
                      onClick={() =>
                        navigate({ page: "settings", privacy: true })
                      }
                    >
                      Privacy controls
                    </button>
                  </div>
                </aside>
                {evidenceError && <RetryWordDetails retry={retryEvidence} />}
              </div>
            )}
            {tool === "Export text" && prepared && (
              <>
                <div className="export-book">
                  <Icon name="file" />
                  <strong>
                    {prepared.filename}
                    <small>{prepared.blob.size.toLocaleString()} bytes</small>
                  </strong>
                </div>
                <ToolRow
                  icon="download"
                  title={exporting ? "Preparing export…" : "Download a copy"}
                  detail="Save the file on your device"
                  disabled={exporting}
                  select={() => void exportText()}
                />
                {canChooseDestination() && (
                  <ToolRow
                    icon="folder"
                    title="Save to device"
                    detail="Choose where to save the file"
                    disabled={exporting}
                    select={() => void exportText("device")}
                  />
                )}
                {typeof navigator.share === "function" && (
                  <ToolRow
                    icon="share"
                    title="More sharing options"
                    detail="Choose a destination on this device"
                    disabled={exporting}
                    select={() => void exportText("share")}
                  />
                )}
                <p className="file-contents">
                  The download saves a local copy. Your audio stays in the
                  library.
                </p>
              </>
            )}
            {tool === "Reading progress" && (
              <>
                <section className="finish-book">
                  <div className="book-landscape" />
                  <h3 lang={doc.lang}>{doc.title}</h3>
                  <p>
                    You can return to any of the {doc.sentences.length}{" "}
                    passages, including your saved passages.
                  </p>
                </section>
                {doc.source && !record.progress.finished && (
                  <ReadingEpisodeNext
                    compact
                    document={doc}
                    repository={repository}
                    beforeOpen={flush}
                  />
                )}
              </>
            )}
          </div>
        </ReadingDialog>
      )}
    </>
  );
}
