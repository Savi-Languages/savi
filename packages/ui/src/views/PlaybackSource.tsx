import { useState, type ReactNode } from "react";
import {
  type LibraryEpisode,
  type DriveEpisode,
  driveLibraryEpisode,
} from "../lib/driveLibrary";
import { EpisodeCover } from "./ShowArtwork";
import { episodeLabel } from "../lib/episodeDisplay";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";
export default function PlaybackSource({
  episode: ep,
  title,
  downloaded,
  remote,
  unavailable,
  download,
  play,
  read,
}: {
  episode: LibraryEpisode;
  title: string;
  downloaded?: boolean;
  unavailable?: { computer: boolean; drive: boolean };
  remote?: DriveEpisode;
  download?: ReactNode;
  play: (episode: LibraryEpisode) => void;
  read: () => void;
}) {
  const [open, setOpen] = useState(false);
  const local = ep.source === "daemon" && !unavailable?.computer;
  const drive = unavailable?.drive ? undefined : remote;
  const label = episodeLabel(ep);
  const code = /^S\d+E\d+$/i.test(label) && title !== label ? label : "";
  function choose(e: LibraryEpisode) {
    setOpen(false);
    play(e);
  }
  return (
    <>
      <button
        type="button"
        className="coast-sheet-row"
        onClick={() => setOpen(true)}
      >
        <Icon name="headphones" />
        <span>
          Playback source
          <small>
            {downloaded
              ? "On device"
              : local
                ? "Original capture"
                : drive
                  ? "Google Drive"
                  : "Transcript only"}
          </small>
        </span>
      </button>
      {open && (
        <ReadingDialog title="Playback source" onClose={() => setOpen(false)}>
          <div className="source-heading" data-coast-art="">
            <EpisodeCover episode={ep} />
            <strong>
              {title}
              <small>{[ep.show, code].filter(Boolean).join(" · ")}</small>
            </strong>
          </div>
          <div className="source-choices">
            <button
              className="coast-sheet-row"
              disabled={!downloaded}
              onClick={() => choose({ ...ep, playback: "saved" })}
            >
              <Icon name="download" />
              <span>
                On device
                <small>
                  {downloaded
                    ? "Play the saved audio and transcript"
                    : "Download this recording first"}
                </small>
              </span>
              <i aria-hidden="true" data-selected={!!downloaded} />
            </button>
            <button
              className="coast-sheet-row"
              disabled={!local}
              onClick={() =>
                choose({ ...ep, drive: undefined, playback: "original" })
              }
            >
              <Icon name="download" />
              <span>
                Original capture
                <small>
                  {local
                    ? "Play from the original recording"
                    : ep.source === "daemon"
                      ? "Reconnect to your computer to play the original"
                      : "Original unavailable here"}
                </small>
              </span>
              <i aria-hidden="true" data-selected={!downloaded && local} />
            </button>
            <button
              className="coast-sheet-row"
              disabled={!drive}
              onClick={() =>
                drive &&
                choose({ ...driveLibraryEpisode(drive), playback: "drive" })
              }
            >
              <Icon name="cloud" />
              <span>
                Google Drive
                <small>
                  {drive
                    ? "Play the synced copy"
                    : unavailable?.drive
                      ? "Reconnect to Google Drive to check for a copy"
                      : "No matching Drive copy"}
                </small>
              </span>
              <i
                aria-hidden="true"
                data-selected={!downloaded && !local && !!drive}
              />
            </button>
            <button
              className="coast-sheet-row"
              onClick={() => {
                setOpen(false);
                read();
              }}
            >
              <Icon name="book" />
              <span>
                Transcript only<small>Open for reading</small>
              </span>
              <i
                aria-hidden="true"
                data-selected={!downloaded && !local && !drive}
              />
            </button>
          </div>
          {download}
        </ReadingDialog>
      )}
    </>
  );
}
