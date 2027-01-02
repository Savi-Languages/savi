import { useState } from "react";
import { Glyph } from "../coast/studio/Glyph";
import ReadingDialog from "./ReadingDialog";
import ProgressSyncPanel, { usePendingProgress } from "./ProgressSyncPanel";
import Icon from "./Icon";
import "../coast/desktop-preview.css";

export default function DesktopPreview({ close }: { close: () => void }) {
  const [show, menu] = useState(true);
  const [ended, quit] = useState(false);
  const [panel, open] = useState<"alert" | "sync" | null>(null);
  const pending = usePendingProgress();
  const count = pending
    ? pending.activity + pending.reading + pending.listening
    : 0;
  return (
    <ReadingDialog title="Soak in the tray" heading="" onClose={close}>
      <section className="coast-desktop-preview">
        <div data-coast-art="" className="coast-horizon" aria-hidden="true">
          <Glyph name="Harbor" />
        </div>
        <div className="coast-system-bar">
          {!ended && (
            <button
              aria-label="Show or hide Soak menu"
              aria-pressed={show}
              onClick={() => menu(!show)}
            >
              <span className="soak-symbol" aria-hidden="true" />
            </button>
          )}
          <Glyph name="Wifi" />
          <time>9:41</time>
          <button aria-label="Exit preview" onClick={close}>
            <Icon name="x" size={18} />
          </button>
        </div>
        <div className="coast-preview-area">
          <div className="coast-preview-welcome">
            <small>Desktop preview</small>
            <h2>{ended ? "Session ended" : "Soak in the tray"}</h2>
            <p>
              {ended
                ? "No desktop process was closed."
                : show
                  ? "Closing the window keeps Soak running. The status " +
                    "line tells you when changes are waiting."
                  : "Select the Soak icon in the menu bar or taskbar " +
                    "to check sync."}
            </p>
            {!ended && (
              <div>
                <button onClick={() => open("alert")}>
                  Preview recording alert <Icon name="warning" size={16} />
                </button>
                <button onClick={() => open("sync")}>
                  Sync details <Icon name="cloud" size={16} />
                </button>
              </div>
            )}
          </div>
          {ended ? (
            <div className="coast-preview-menu">
              <strong>Soak has quit</strong>
              <p>Waiting changes stay on this device.</p>
              <button onClick={() => quit(false)}>Reopen Soak</button>
            </div>
          ) : show ? (
            <div className="coast-preview-menu">
              <div role="status">
                <Icon name="cloud" size={22} />
                <span>
                  <small>Cloud sync</small>
                  {pending === null
                    ? "Couldn’t check sync"
                    : !pending
                      ? "Checking…"
                      : count
                        ? count +
                          (count === 1 ? " change" : " changes") +
                          " waiting"
                        : "Up to date"}
                </span>
              </div>
              <button onClick={close}>
                <Icon name="home" size={20} /> Show Soak
              </button>
              <button onClick={() => quit(true)}>
                <Icon name="x" size={20} /> Quit
              </button>
            </div>
          ) : null}
        </div>
      </section>
      {panel === "sync" && (
        <ReadingDialog title="Sync details" onClose={() => open(null)}>
          <ProgressSyncPanel />
        </ReadingDialog>
      )}
      {panel === "alert" && (
        <RecordingPreview dismiss={() => open(null)} settings={close} />
      )}
    </ReadingDialog>
  );
}

export function RecordingPreview({
  dismiss,
  settings,
}: {
  dismiss: () => void;
  settings: () => void;
}) {
  return (
    <ReadingDialog
      title="No sound is reaching Soak"
      onClose={dismiss}
      footer={
        <div className="coast-fault-actions">
          <button onClick={dismiss}>Dismiss</button>
          <button className="coast-sheet-done" onClick={settings}>
            Show Soak
          </button>
        </div>
      }
    >
      <div className="coast-fault-preview">
        <div>
          <Icon name="warning" size={22} />
          The recorder is running, but this episode has no saved audio.
        </div>
        <p>
          Check that the tab is playing on this computer and isn’t muted. On
          macOS, allow Soak in Privacy &amp; Security under Screen &amp; System
          Audio Recording. Restart the episode.
        </p>
        <button className="coast-sheet-row" onClick={settings}>
          <Icon name="headphones" /> Background listening
        </button>
      </div>
    </ReadingDialog>
  );
}
