import { useState } from "react";
import { Glyph } from "../coast/studio/Glyph";
import { trackAnalyticsEvent } from "../lib/analytics";
import { api } from "../lib/instances";
import { toSaviError, type SaviError } from "../lib/saviError";
import FaultNotice from "./FaultNotice";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import { TitleAndDescription } from "./TitleAndDescription";

export function DeleteSimulationButton({
  subtitle,
  poster,
  id,
  title,
  onDeleted,
}: {
  id: string;
  title: string;
  subtitle: string;
  poster?: string | null;
  onDeleted(id: string): void;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaviError | null>(null);
  const dismiss = () => {
    if (!busy) {
      setArmed(false);
      setError(null);
    }
  };
  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteSimulation(id);
      trackAnalyticsEvent({ event: "show_simulation_deleted" });
      onDeleted(id);
    } catch (e) {
      setBusy(false);
      setError(
        toSaviError(e, {
          component: "ui.simulationRow",
          code: "delete_failed",
        }),
      );
    }
  }
  return (
    <>
      <button className="forecast-remove" onClick={() => setArmed(true)}>
        <Icon name="trash" size={18} /> Remove forecast
      </button>
      {armed && (
        <ReadingDialog
          title="Remove forecast?"
          onClose={dismiss}
          footer={
            <div className="forecast-actions">
              <button disabled={busy} onClick={dismiss}>
                Keep
              </button>
              <button
                disabled={busy}
                className="remove-confirm"
                onClick={() => void remove()}
              >
                <Icon name="trash" size={18} />
                {busy ? "Removing…" : "Remove"}
              </button>
            </div>
          }
        >
          <div className="source-heading" data-coast-art="">
            {poster ? <img alt="" src={poster} /> : <Glyph name="Harbor" />}
            <TitleAndDescription title={title} description={subtitle} />
          </div>
          <p className="forecast-warning">
            This removes the estimate from Forecasts. Your recordings, progress
            and vocabulary stay in Soak.
          </p>
          {error && <FaultNotice fault={error} />}
        </ReadingDialog>
      )}
    </>
  );
}
