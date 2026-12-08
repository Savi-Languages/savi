import { useState } from "react";
import { drainSoon, queue } from "../lib/instances";
import Icon from "./Icon";
import { SaviError } from "../lib/saviError";

/**
 * Keep flagging separate from timestamp playback and confirm durable storage.
 */
export default function LineFlagButton({
  episodeId,
  lineId,
  onFlag,
  onError,
}: {
  episodeId: string;
  lineId: number;
  onFlag?(): Promise<void>;
  onError?(message: string): void;
}) {
  const [flagged, setFlagged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <button
        type="button"
        className="line-flag-button"
        disabled={flagged || saving}
        aria-busy={saving || undefined}
        aria-label={
          flagged
            ? `Line ${lineId + 1} flagged`
            : saving
              ? `Saving line ${lineId + 1} for review`
              : `Flag line ${lineId + 1} for review`
        }
        aria-pressed={flagged}
        onClick={() => {
          setSaving(true);
          setError("");
          void (
            onFlag ? onFlag() : queue.enqueue("flag", { episodeId, lineId })
          )
            .then(() => {
              setFlagged(true);
              drainSoon();
            })
            .catch((error) =>
              (onError ?? setError)(
                error instanceof SaviError
                  ? error.summary
                  : error instanceof Error
                    ? error.message
                    : "Could not save the flag. Try again.",
              ),
            )
            .finally(() => setSaving(false));
        }}
      >
        {saving ? (
          <span aria-hidden="true" className="savi-loading-mark" />
        ) : (
          <Icon name="flag" size={16} />
        )}
      </button>
      {error && <span role="alert">{error}</span>}
    </>
  );
}
