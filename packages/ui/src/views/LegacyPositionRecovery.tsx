import { useState } from "react";
import { api, positions } from "../lib/instances";
import { accountSubject } from "../lib/accountSubject";
import { formatDuration } from "../lib/format";

export default function LegacyPositionRecovery({
  episodeKey,
  legacyId,
  onRecover,
}: {
  episodeKey: string;
  legacyId: string;
  onRecover(ms: number): void;
}) {
  const [owner] = useState(() => {
    try {
      return accountSubject(api.token);
    } catch {
      return "";
    }
  });
  const [legacy, setLegacy] = useState(() =>
    positions.loadLocal(episodeKey, legacyId) === null
      ? positions.legacyPosition(episodeKey, legacyId)
      : null,
  );
  const [error, setError] = useState("");
  if (legacy === null) return null;
  return (
    <div className="transcript-hint" role="status">
      <p>
        An earlier session on this device stopped at {formatDuration(legacy)}.
        Restore it only if it was yours.
      </p>
      <button
        type="button"
        className="primary-btn"
        onClick={() => {
          try {
            const ms = positions.recoverLegacy(episodeKey, owner, legacyId);
            if (ms !== null) onRecover(ms);
            setLegacy(null);
          } catch (e) {
            setError(
              e instanceof Error
                ? e.message
                : "Could not restore the position.",
            );
          }
        }}
      >
        Restore my previous position
      </button>
      <button type="button" onClick={() => setLegacy(null)}>
        Keep current position
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
