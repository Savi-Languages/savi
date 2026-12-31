import {
  usePlayerAudioSource,
  useStreamState,
} from "./player/playerAudioSource";
import {
  usePersistPlayerPosition,
  useCheckpointState,
} from "./player/playerCheckpoints";
import { usePlayerClock } from "./player/playerClock";
import { useCloudPlayerPosition } from "./player/playerCloudPosition";
import {
  usePlayerSpeedAndPreview,
  usePlaybackIntent,
  usePlaybackSession,
  usePlayerElement,
} from "./player/playerElementState";
import { usePlayerEngagement } from "./player/playerEngagement";
import { renderPlayerLayout } from "./player/playerLayout";
import { createStudyDialogs } from "./player/playerLayoutDialogs";
import { createPlayerTranscriptPaper } from "./player/playerLayoutTranscript";
import { renderPlayerElement } from "./player/playerMediaElement";
import { createMetadataHandlers } from "./player/playerMediaMetadata";
import {
  usePlaybackStarted,
  usePlayerMediaSession,
} from "./player/playerMediaSession";
import {
  usePlayerPosition,
  useSeekState,
  usePlayerTimeState,
} from "./player/playerPosition";
import { usePlayerQueue } from "./player/playerQueue";
import { usePlayerRecovery } from "./player/playerRecovery";
import { usePlayerSeeking } from "./player/playerSeeking";
import {
  useLoadPlayerTranscript,
  usePlayerViewport,
  useEpisodeArtwork,
  usePlayerTranscript,
} from "./player/playerTranscript";
import {
  usePlayerTranslationViewport,
  useTranscriptModal,
  usePlayerStudyActions,
  usePlayerTranslations,
  usePlayerStudyState,
} from "./player/playerTranscriptStudy";
import { usePlayerTransport } from "./player/playerTransport";
import { usePlayerControls } from "./player/playerViewState";
import type { PlayerViewProps } from "./player/playerViewTypes";

export { blocksPlayerShortcut } from "./player/usePlayerShortcuts";
export { playPlayerSentence } from "./player/playerTransport";

export default function PlayerView({
  episode,
  episodeMode,
  showKey,
  accountId,
  autoPlay = false,
  preview = false,
  covered = false,
  footerInset = false,
  handoff,
  onPlayRequest,
  minimized = false,
  competingAudio = false,
  takeRevision = 0,
  hideCompactControls = false,
  withSidebar = false,
  dockHost,
  onBack,
  onExpand,
  onDismiss,
  onSynthesis,
  onTakes,
  repeatOnEnded = false,
  nextEpisode,
  queueLoading = false,
  onEnded,
  episodeNavigation,
}: PlayerViewProps) {
  const transcript = usePlayerTranscript({ accountId, episode });
  const time = usePlayerTimeState({ preview, episode, transcript });
  const artwork = useEpisodeArtwork({ episode, showKey });
  const studyState = usePlayerStudyState({
    episode,
    accountId,
    transcript,
    minimized,
  });
  const element = usePlayerElement({
    competingAudio,
    hideCompactControls,
    transcript,
  });
  const viewState = usePlayerControls(
    transcript,
    element.sourceLang,
    element.captionControl,
    episodeMode,
  );
  const activity = usePlayerEngagement({
    episode,
    preview,
    minimized,
    element,
    transcript,
  });
  const viewport = usePlayerViewport({ viewState, minimized });
  const checkpoints = useCheckpointState({ episode });
  const seekState = useSeekState({ transcript });
  const session = usePlaybackSession({
    element,
    episode,
    preview,
    covered,
    transcript,
  });
  const stream = useStreamState({ episode, seekState, transcript });
  const intent = usePlaybackIntent({
    session,
    viewState,
    handoff,
    element,
    preview,
    queueLoading,
  });
  const source = usePlayerAudioSource({
    stream,
    element,
    checkpoints,
    time,
    seekState,
    intent,
    session,
    viewState,
    episode,
    accountId,
    takeRevision,
    transcript,
  });
  useLoadPlayerTranscript({
    viewState,
    transcript,
    element,
    stream,
    applyHeldSeek: (audio) => position.applyHeldSeek(audio),
    episode,
    viewport,
    activity,
  });
  const position = usePlayerPosition({
    element,
    preview,
    seekState,
    activity,
    checkpoints,
    stream,
    time,
    source,
    transcript,
    episode,
    viewState,
    viewport,
  });
  const clock = usePlayerClock({
    element,
    session,
    activity,
    checkpoints,
    time,
    position,
    viewport,
    transcript,
    seekState,
    viewState,
  });
  const speedState = usePlayerSpeedAndPreview({ session, episode, element });
  const translation = usePlayerTranslations({
    episode,
    element,
    studyState,
    transcript,
  });
  usePersistPlayerPosition({
    preview,
    element,
    checkpoints,
    position,
    seekState,
    refreshFromCloud: () => cloud.refreshFromCloud(),
  });
  const cloud = useCloudPlayerPosition({
    element,
    stream,
    seekState,
    position,
    checkpoints,
    time,
    viewState,
    viewport,
    episode,
    preview,
    session,
  });
  const seeking = usePlayerSeeking({
    element,
    stream,
    checkpoints,
    time,
    preview,
    seekState,
    session,
    viewport,
    viewState,
    position,
    transcript,
  });
  const recovery = usePlayerRecovery({
    element,
    seekState,
    session,
    viewState,
    source,
    checkpoints,
    time,
    stream,
    intent,
    preview,
    autoPlay,
    minimized,
    handoff,
    activity,
  });
  const transport = usePlayerTransport({
    session,
    element,
    handoff,
    episode,
    onPlayRequest,
    intent,
    recovery,
    viewState,
    covered,
    preview,
    time,
    stream,
    seekState,
    checkpoints,
    position,
    seeking,
    viewport,
  });
  const navigation = usePlayerQueue({
    minimized,
    covered,
    preview,
    queueLoading,
    repeatOnEnded,
    seeking,
    transport,
    element,
    session,
    episode,
    nextEpisode,
    onEnded,
    transcript,
    artwork,
    time,
    viewState,
    intent,
  });
  usePlayerMediaSession({
    preview,
    element,
    episode,
    handoff,
    transcript,
    artwork,
    transport,
    intent,
    seeking,
    position,
  });
  const studyActions = usePlayerStudyActions({
    translation,
    element,
    session,
    studyState,
    transcript,
    recovery,
    episode,
    viewState,
    transport,
  });
  useTranscriptModal({ studyState, viewState, viewport, transcript });
  const started = usePlaybackStarted({
    preview,
    element,
    session,
    viewState,
    activity,
    clock,
  });
  usePlayerTranslationViewport({
    transcript,
    translation,
    viewState,
    studyActions,
    viewport,
  });
  const metadata = createMetadataHandlers({
    preview,
    autoPlay,
    session,
    viewState,
    episode,
    time,
    speedState,
    stream,
    seekState,
    position,
    checkpoints,
    element,
    transport,
    cloud,
    intent,
    source,
  });
  const media = renderPlayerElement({
    preview,
    session,
    element,
    accountId,
    episode,
    handoff,
    onEnded,
    intent,
    clock,
    checkpoints,
    position,
    recovery,
    viewState,
    seekState,
    activity,
    started,
    time,
    navigation,
    metadata,
  });
  if (covered || (minimized && hideCompactControls)) return <>{media}</>;
  const transcriptPaper = createPlayerTranscriptPaper({
    studyActions,
    transcript,
    viewport,
    viewState,
    preview,
    episode,
    checkpoints,
    seeking,
    time,
    element,
    transport,
    studyState,
    translation,
  });
  const dialogs = createStudyDialogs({
    recovery,
    viewState,
    transcript,
    seeking,
    element,
    studyActions,
    studyState,
    episode,
    onSynthesis,
    onTakes,
    transport,
    speedState,
    preview,
    intent,
    viewport,
    translation,
    session,
  });
  return renderPlayerLayout({
    checkpoints,
    minimized,
    withSidebar,
    competingAudio,
    preview,
    footerInset,
    transport,
    studyActions,
    time,
    onExpand,
    onDismiss,
    dockHost,
    onBack,
    episodeNavigation,
    episode,
    activity,
    seekState,
    recovery,
    playbackElement: media,
    dialogs,
    intent,
    session,
    transcript,
    seeking,
    viewState,
    stream,
    source,
    element,
    artwork,
    transcriptPaper,
    position,
    speedState,
  });
}
