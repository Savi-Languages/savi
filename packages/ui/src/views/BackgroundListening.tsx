import DesktopPreview, { RecordingPreview } from "./DesktopPreview";
import { type ReactNode, useState } from "react";
import { useConsentState } from "../lib/captureConsent";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import { PreferencePage } from "./SettingsGroup";
import {
  BackgroundModel,
  useBackgroundModel,
  type SpeechModelClient,
} from "./BackgroundModel";

export interface ListeningControl {
  model?: SpeechModelClient;
  enabled: boolean;
  busy: boolean;
  error: string;
  change(enabled: boolean): void;
}

export default function BackgroundListening({
  control,
  children,
  count,
}: {
  control?: ListeningControl;
  children: ReactNode;
  count: number;
}) {
  const consent = useConsentState();
  const status = useBackgroundModel(control?.model);
  const [view, setView] = useState<"tray" | "alert" | "consent" | null>(null);
  const close = () => setView(null);
  if (!control)
    return (
      <PreferencePage
        title="Practice apps"
        keywords="deliberate activity"
        icon="stats"
      >
        {children}
      </PreferencePage>
    );
  return (
    <div className="settings-group-body">
      <label className="pref-toggle">
        <span>
          <strong>Listen on this computer</strong>
          <small className="block text-muted">
            Transcribe speech locally while Soak is open.
          </small>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label="Listen on this computer"
          checked={control.enabled}
          disabled={control.busy || (!control.enabled && !status.ready)}
          onChange={(e) => control.change(e.currentTarget.checked)}
        />
      </label>
      {control.error && <p role="alert">{control.error}</p>}
      <p className="text-sm text-muted">
        Background audio is processed in memory. Word history and optional
        sentence excerpts have their own controls. Recordings you start
        separately keep running until stopped.
      </p>
      {control.model && (
        <BackgroundModel status={status} listening={control.enabled} />
      )}
      <h2 className="pref-subtitle">Deliberate practice</h2>
      <details className="settings-group">
        <summary>
          <Icon name="stats" />
          <span>
            Which apps count?
            <small className="block text-muted">
              {count} {count === 1 ? "prefix" : "prefixes"} saved
            </small>
          </span>
        </summary>
        {children}
      </details>
      <h2 className="pref-subtitle">While the window is hidden</h2>
      <div>
        <div className="settings-group">
          <button className="pref-row" onClick={() => setView("tray")}>
            <Icon name="cloud" />
            <span>
              Desktop tray
              <small className="block text-muted">
                Sync status, reopen or quit
              </small>
            </span>
          </button>
        </div>
        <div className="settings-group">
          <button className="pref-row" onClick={() => setView("alert")}>
            <Icon name="warning" />
            <span>
              Recording alerts
              <small className="block text-muted">
                When the system stops sending audio
              </small>
            </span>
          </button>
        </div>
      </div>
      <button
        className="settings-key-trigger"
        onClick={() => setView("consent")}
      >
        Review listening consent
      </button>
      {view === "consent" && (
        <ReadingDialog title="Listening consent" onClose={close}>
          {consent.status === "accepted" && (
            <p>
              Accepted on{" "}
              {new Date(consent.consent.acceptedAtMs).toLocaleDateString()}.
            </p>
          )}
          <p>
            Soak can listen to audio from other apps, including private calls.
            Background transcription runs on this computer. Word events sync to
            your account. Disable listening here before private activity.
          </p>
          {control.enabled && (
            <button
              className="settings-key-trigger"
              disabled={control.busy}
              onClick={() => {
                control.change(false);
                close();
              }}
            >
              Stop background listening
            </button>
          )}
        </ReadingDialog>
      )}
      {view === "tray" && <DesktopPreview close={close} />}
      {view === "alert" && (
        <RecordingPreview dismiss={close} settings={close} />
      )}
    </div>
  );
}
