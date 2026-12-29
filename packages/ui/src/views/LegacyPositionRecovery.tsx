import { TitleAndDescription } from "./TitleAndDescription";
import { EpisodeCover } from "./ShowArtwork";
import type { episodeLabel } from "../lib/episodeDisplay";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";
import { useState } from "react";
import { api, positions } from "../lib/instances";
import { accountSubject } from "../lib/accountSubject";
import { formatDuration } from "../lib/format";

export default function LegacyPositionRecovery({
  title,
  episodeKey,
  legacyId,
  episode,
  lines,
  onRecover,
}: {
  title: string;
  episodeKey: string;
  legacyId: string;
  episode: Parameters<typeof episodeLabel>[0];
  lines: readonly { startMs: number }[];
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

  const [mine, confirm] = useState(false);
  if (legacy === null || !owner) return null;
  const close = () => setLegacy(null);
  function restore() {
    if (!mine) return;
    try {
      if (accountSubject(api.token) !== owner)
        throw Error("Account changed. Reopen this episode.");
      const ms = positions.recoverLegacy(episodeKey, owner, legacyId);
      if (ms === null) throw Error("This position is no longer available.");
      onRecover(ms);
      close();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not restore the position.",
      );
    }
  }
  let passage = lines.length - 1;
  while (passage >= 0 && lines[passage].startMs > legacy) passage--;

  return (
    <>
      <div className="coast-recovery-cover" aria-hidden="true">
        <div data-coast-art="">
          <EpisodeCover episode={episode} />
        </div>
        <strong>{title}</strong>
        <small>
          {episode.show && episode.show + " · "}
          {lines.length} {lines.length === 1 ? "passage" : "passages"}
        </small>
      </div>
      <ReadingDialog
        sheet
        title="Is this your place?"
        onClose={close}
        footer={
          <>
            <button
              className="coast-sheet-done"
              disabled={!mine}
              onClick={restore}
            >
              <Icon name="refresh" size={17} /> Restore my previous position
            </button>
            <button className="coast-sheet-done position-keep" onClick={close}>
              Keep current position
            </button>
          </>
        }
      >
        <div className="position-info">
          <span data-coast-art="" className="coast-recovery-thumb">
            <EpisodeCover episode={episode} />
          </span>
          <TitleAndDescription
            as="div"
            title={title}
            description={
              <>
                Earlier session ·{" "}
                {passage >= 0 ? "Passage " + (passage + 1) + " · " : ""}
                {formatDuration(legacy)}
              </>
            }
          />
        </div>
        <p className="position-note">
          Another session stopped here on this device. Restore this position
          only if it was yours.
        </p>
        <button
          className="position-owner"
          role="switch"
          aria-checked={mine}
          onClick={() => confirm(!mine)}
        >
          That session was mine
          <i aria-hidden="true" />
        </button>
        {error && <p role="alert">{error}</p>}
      </ReadingDialog>
    </>
  );
}
