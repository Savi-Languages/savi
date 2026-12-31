import type { RecallSession } from "../../lib/episodeRecall";
import { learnerKey } from "../../lib/localEvidence";
import { useSearchReturn } from "../../lib/useSearchReturn";
import type { SaviError } from "../../lib/saviError";
import type { Sidecar } from "../../lib/types";
import type { useCaptionMode } from "../ListeningCaptions";
import type { PlayerViewProps } from "./playerViewTypes";
import { useState } from "react";

export function usePlayerControls(
  { sidecar, sidecarKey }: { sidecar: Sidecar | null; sidecarKey: string },
  sourceLang: string,
  captions: ReturnType<typeof useCaptionMode>,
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
  const findScope = "episode:" + JSON.stringify([sidecarKey, sourceLang]);
  const dismissFind = useSearchReturn(findScope, setFinding);
  const [moment, saveMoment] = useState<number>();
  const [flagGroup, setFlagGroup] = useState<number>();
  const [sessionFlags, setSessionFlags] = useState<{
    transcript: Sidecar;
    ids: ReadonlySet<number>;
  }>();
  const [playing, setPlaying] = useState(false);
  const [recall, offerRecall] = useState<{
    session: RecallSession;
    source: Sidecar;
  }>();
  const [attempt, showAttempt] = useState<RecallSession>();
  const availableRecall =
    recall && recall.source === sidecar && recall.session.owner === learnerKey()
      ? recall.session
      : undefined;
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
    setListen(next: boolean) {
      if (listen && !next && captions.mode !== "full") captions.record("exits");
      setListen(next);
    },
    findScope,
    dismissFind,
    offerRecall,
    availableRecall,
    attempt,
    showAttempt,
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
