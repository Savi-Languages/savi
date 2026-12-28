import {
  createContext,
  useContext,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  canTranscribeReadingAudio,
  readingDefaultModel,
  saveReadingDefaultModel,
  READING_MODELS,
} from "../lib/readingImportMedia";
import SpeechModelChoices from "./SpeechModelChoices";
import { navigate } from "../lib/navigation";
import Inbox from "./ImmersionInbox";
import ReadingImport from "./ReadingImport";
import NetflixImportSection from "./NetflixImportSection";
import ReadingDialog from "./ReadingDialog";
import Icon, { type IconName } from "./Icon";

export type CaptureEntryPoint = { back(): void; finish(): void };
export type CaptureRenderer = (entry?: CaptureEntryPoint) => ReactNode;
export const DeviceCapture = createContext<CaptureRenderer | undefined>(
  undefined,
);

export default function AddToSoak(props: ComponentProps<typeof ReadingImport>) {
  const { onClose } = props;
  const capture = useContext(DeviceCapture);
  const [panel, open] = useState("");
  const back = () => open("");
  if (panel === "inbox")
    return <Inbox {...props} onClose={back} key={props.repository.scope} />;
  if (panel === "models") return <DeviceModels back={back} />;
  if (panel === "book" || panel === "paste")
    return (
      <ReadingImport {...props} pasteFirst={panel === "paste"} onClose={back} />
    );
  if (panel === "history")
    return (
      <ReadingDialog page title="Import Netflix history" onClose={back}>
        <NetflixImportSection page />
      </ReadingDialog>
    );
  if (panel === "capture" && capture) return capture({ back, finish: onClose });
  const row = (
    icon: IconName,
    label: string,
    note: string,
    click: () => void,
  ) => (
    <button type="button" className="coast-sheet-row" onClick={click}>
      <Icon name={icon} />
      <span>
        {label}
        <small>{note}</small>
      </span>
    </button>
  );
  return (
    <ReadingDialog title="Add to Soak" onClose={onClose}>
      <div className="coast-add">
        {row(
          "download",
          "Immersion inbox",
          "Review shared items before importing",
          () => open("inbox"),
        )}
        <h3>Reading</h3>
        {row("book", "Add a book", "Text, PDF, audiobook or subtitles", () =>
          open("book"),
        )}
        {row("copies", "Paste text", "Turn a passage into a reading", () =>
          open("paste"),
        )}
        {row(
          "captions",
          "Choose a show",
          "Read or listen to an episode",
          () => {
            onClose();
            navigate({ page: "relisten" });
          },
        )}
        <h3>Listening</h3>
        {capture &&
          row(
            "waveform",
            "Record device audio",
            "Keep the audio and check the transcript",
            () => open("capture"),
          )}
        {row("cloud", "Get audio from Drive", "Listen on this device", () => {
          onClose();
          navigate({ page: "settings", drive: true });
        })}
        {row(
          "media",
          "Import viewing history",
          "Preview your Netflix activity",
          () => open("history"),
        )}
        {canTranscribeReadingAudio() && READING_MODELS.length > 0 && (
          <button
            type="button"
            className="coast-model-link"
            onClick={() => open("models")}
          >
            On-device speech models <Icon name="chevronRight" size={16} />
          </button>
        )}
      </div>
    </ReadingDialog>
  );
}

function DeviceModels({ back }: { back: () => void }) {
  const [model, select] = useState(readingDefaultModel);
  const [failed, report] = useState(false);
  return (
    <ReadingDialog
      title="On-device speech models"
      onClose={back}
      footer={
        <button
          type="button"
          className="coast-sheet-done"
          onClick={() => {
            if (saveReadingDefaultModel(model)) back();
            else report(true);
          }}
        >
          Save default
        </button>
      }
    >
      <p>
        Choose a default for new audiobook transcripts on this device. Existing
        drafts keep their model.
      </p>
      <SpeechModelChoices model={model} onChange={select} />
      {failed && (
        <p role="alert">
          Couldn’t save the default. You can still choose a model when adding an
          audiobook.
        </p>
      )}
    </ReadingDialog>
  );
}
