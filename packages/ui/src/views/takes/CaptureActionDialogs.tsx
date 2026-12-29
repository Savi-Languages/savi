import { captureCoverage } from "../../lib/captureCoverage";

import LoadingLabel from "../LoadingLabel";
import { type SaviError } from "../../lib/saviError";

import FaultNotice from "../FaultNotice";
import Icon from "../Icon";
import ReadingDialog from "../ReadingDialog";
import type { ReactNode } from "react";
import { clock } from "./captureCoverageView";

export function RebuildCaptureDialog({
  summary,
  sections,
  numbers,
  busy,
  available,
  close,
  rebuild,
}: {
  summary: ReactNode;
  sections: ReturnType<typeof captureCoverage>;
  numbers: ReadonlyMap<string, number>;
  busy: boolean;
  available: number;
  close(): void;
  rebuild(): Promise<void>;
}) {
  return (
    <ReadingDialog
      sheet
      title="Rebuild episode"
      onClose={close}
      footer={
        <button
          className="capture-primary"
          disabled={!!busy || !available}
          onClick={() => void rebuild()}
        >
          <Icon name="refresh" size={18} /> Rebuild
        </button>
      }
    >
      {summary}
      <div className="capture-detail capture-intervals">
        {sections.map((s) => (
          <p key={s.start}>
            <Icon name="waveform" size={18} />
            <strong>{s.id ? "Capture " + numbers.get(s.id) : "Gap"}</strong>
            {clock(s.start)} – {clock(s.end)}
          </p>
        ))}
        <aside>
          Disabled captures are kept. Rebuilding uses the priority order shown
          above.
        </aside>
      </div>
    </ReadingDialog>
  );
}

export function RemoveCaptureDialog({
  busy,
  closeRemoval,
  remove,
  number,
  actionError,
}: {
  busy: "delete" | "rebuild" | null;
  closeRemoval(): void;
  remove(): Promise<void>;
  number: number | undefined;
  actionError: SaviError | null;
}) {
  return (
    <ReadingDialog
      title="Remove capture?"
      onClose={closeRemoval}
      footer={
        <div className="capture-remove-actions">
          <button disabled={!!busy} onClick={closeRemoval}>
            Cancel
          </button>
          <button
            className="danger"
            disabled={!!busy}
            onClick={() => void remove()}
          >
            {busy === "delete" ? (
              <LoadingLabel>Removing…</LoadingLabel>
            ) : (
              "Remove capture"
            )}
          </button>
        </div>
      }
    >
      <p>
        Removing capture {number} deletes its audio and rebuilds the episode
        from the remaining captures.
      </p>
      {actionError && <FaultNotice fault={actionError} />}
    </ReadingDialog>
  );
}
