import type { SaviError } from "../../lib/saviError";
import type { Sidecar } from "../../lib/types";
import type { PlayerViewProps } from "./playerViewTypes";
import { useState } from "react";

export function usePlayerControls(
  episodeMode?: PlayerViewProps["episodeMode"],
) {
  const [error, setError] = useState<SaviError | null>(null);
  // Kept apart from `error` (transcript/source resolution) so recovering the
  // <audio> element can clear ITS failure without hiding a sidecar failure.
  const [audioError, setAudioError] = useState<SaviError | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);
  const localMode = useState(false);
  const [listen, setListen] = episodeMode ?? localMode;
  const [finding, setFinding] = useState(false);
  const [moment, saveMoment] = useState<number>();
  const [flagGroup, setFlagGroup] = useState<number>();
  const [sessionFlags, setSessionFlags] = useState<{
    transcript: Sidecar;
    ids: ReadonlySet<number>;
  }>();
  const [playing, setPlaying] = useState(false);
  const [playerSettingsOpen, setPlayerSettingsOpen] = useState(false);
  return {
    error,
    setError,
    audioError,
    setAudioError,
    reloadNonce,
    setReloadNonce,
    activeIndex,
    setActiveIndex,
    listen,
    setListen,
    finding,
    setFinding,
    moment,
    saveMoment,
    flagGroup,
    setFlagGroup,
    sessionFlags,
    setSessionFlags,
    playing,
    setPlaying,
    playerSettingsOpen,
    setPlayerSettingsOpen,
  };
}
